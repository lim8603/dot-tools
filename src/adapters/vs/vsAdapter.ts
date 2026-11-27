import { basename, dirname, join, relative } from 'node:path';
import * as vscode from 'vscode';
import { folderRelative, projectRelPath } from '../../core/projectPath';
import { DevSwitcherError } from '../../core/errors';
import { ensureExtension } from '../../core/ensureExtension';
import { excludeGlob } from '../../core/workspaceExclude';
import {
  ChipItem,
  CleanScope,
  DiagnosticProbe,
  InvocationConfig,
  LanguageAdapter,
  ProjectInfo,
  Selection,
} from '../../core/types';
import { notImplemented } from '../notImplemented';
import {
  VsBridge,
  VsManifestEntry,
  classifyVsManifests,
  describeVcxprojType,
  filterGeneratedManifests,
  manifestStem,
  msbuildBuildArgs,
  parseVcxprojConfigurations,
  solutionProperties,
  userMsbuildProperties,
} from './vsBridge';
import {
  SolutionMember,
  SolutionModel,
  findMember,
  isTargetable,
  memberAliases,
  memberConfig,
  parseSolution,
} from './vsSolution';

const bridge = new VsBridge();

const VS_TASK_TYPE = 'devSwitcher.vs';
const CPPTOOLS_EXTENSION = 'ms-vscode.cpptools';

/** Chip fallbacks when a manifest declares no configurations (fail-open defaults). */
const DEFAULT_CONFIGURATIONS = ['Debug', 'Release'];
const DEFAULT_PLATFORMS = ['x64', 'Win32'];

/** Settings-page option holding the user's own MSBuild properties (ADR-026). */
const MSBUILD_PROPERTIES = 'msbuildProperties';

/** A .vcxproj's own configurations/platforms + library kind, cached from listProjects. */
interface VcxprojMeta {
  configurations: string[];
  platforms: string[];
  /** 'static library' / 'dynamic library' … for library vcxprojs; undefined = runnable. */
  libraryKind?: string;
}

const vcxprojCache = new Map<string, VcxprojMeta>(); // vcxproj fsPath → meta
const solutionCache = new Map<string, SolutionModel>(); // .sln/.slnx fsPath → model

/** Whether a project entry is a solution root (.sln/.slnx) rather than a vcxproj. */
function isSolution(project: ProjectInfo): boolean {
  return /\.slnx?$/i.test(project.manifestPath);
}

function solutionKind(path: string): 'sln' | 'slnx' | undefined {
  return /\.sln$/i.test(path) ? 'sln' : /\.slnx$/i.test(path) ? 'slnx' : undefined;
}

function manifestKind(path: string): 'sln' | 'slnx' | 'vcxproj' | undefined {
  return solutionKind(path) ?? (/\.vcxproj$/i.test(path) ? 'vcxproj' : undefined);
}

/** Read a manifest's text via workspace.fs (remote-safe, ADR-008); undefined when unreadable. */
async function readManifest(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined; // unreadable — the watcher retries on save
  }
}

function parseVcxprojMeta(content: string): VcxprojMeta {
  return { ...parseVcxprojConfigurations(content), libraryKind: describeVcxprojType(content) };
}

/** A .vcxproj's metadata, re-read from disk on a cold cache (listProjects normally ran first). */
async function vcxprojMeta(path: string): Promise<VcxprojMeta> {
  const cached = vcxprojCache.get(path);
  if (cached) {
    return cached;
  }
  const meta = parseVcxprojMeta((await readManifest(vscode.Uri.file(path))) ?? '');
  vcxprojCache.set(path, meta);
  return meta;
}

/** A solution's model, re-read from disk on a cold cache; undefined when unreadable. */
async function solutionModel(path: string): Promise<SolutionModel | undefined> {
  const cached = solutionCache.get(path);
  const kind = solutionKind(path);
  if (cached || !kind) {
    return cached;
  }
  const content = await readManifest(vscode.Uri.file(path));
  if (content === undefined) {
    return undefined;
  }
  const model = parseSolution(content, kind);
  solutionCache.set(path, model);
  return model;
}

/** The owning solution's path for a member .vcxproj (ADR-019: `parentId` is the solution's
 *  `vs:<rel>` id, so the path derives without a registry lookup); undefined when standalone. */
function solutionPathOf(project: ProjectInfo): string | undefined {
  if (project.parentId?.startsWith('vs:')) {
    return join(project.workspaceFolder.uri.fsPath, folderRelative(project.parentId.slice('vs:'.length), project.workspaceFolder));
  }
  return undefined;
}

/** A member project as its solution sees it (ADR-026). */
interface MemberContext {
  solutionPath: string;
  model: SolutionModel;
  member: SolutionMember;
}

function contextFrom(project: ProjectInfo, solutionPath: string, model: SolutionModel | undefined): MemberContext | undefined {
  const member = model ? findMember(model, relative(dirname(solutionPath), project.manifestPath)) : undefined;
  return model && member ? { solutionPath, model, member } : undefined;
}

/** The member's solution context, loading the solution if needed; undefined for a solution
 *  root, a standalone project, or a solution that cannot be read (→ the project's own view). */
async function memberContext(project: ProjectInfo): Promise<MemberContext | undefined> {
  const solutionPath = isSolution(project) ? undefined : solutionPathOf(project);
  return solutionPath ? contextFrom(project, solutionPath, await solutionModel(solutionPath)) : undefined;
}

/** Sync peek of memberContext from the cache (the sync task builders; listProjects and
 *  prepareInvocation fill it). */
function peekMemberContext(project: ProjectInfo): MemberContext | undefined {
  const solutionPath = isSolution(project) ? undefined : solutionPathOf(project);
  return solutionPath ? contextFrom(project, solutionPath, solutionCache.get(solutionPath)) : undefined;
}

/** The active configuration (profile chip), default Debug. */
function activeCfg(sel: Selection): string {
  return typeof sel.values.profile === 'string' ? sel.values.profile : 'Debug';
}

/** The active platform (architecture chip), default x64. */
function activePlatform(sel: Selection): string {
  return typeof sel.values.architecture === 'string' ? sel.values.architecture : 'x64';
}

/** The user's MSBuild properties from the active overlay (settings page, ADR-026). */
function userProperties(config: InvocationConfig): string[] {
  return userMsbuildProperties(config.compiler?.[MSBUILD_PROPERTIES]);
}

/** Task env from the overlay (config.env) — mirrors the other adapters; undefined when empty. */
function taskEnv(config: InvocationConfig): Record<string, string> | undefined {
  const env: Record<string, string> = { ...(config.env ?? {}) };
  return Object.keys(env).length > 0 ? env : undefined;
}

/** One MSBuild invocation: what to hand MSBuild and with which global properties. */
interface MsbuildCall {
  manifest: string;
  configuration: string;
  platform: string;
  properties: string[];
  /** Solution metaproj target that builds just this member (`Libs\My_Lib`). */
  target?: string;
}

/**
 * A member .vcxproj called directly, in its solution's context (ADR-026): the project
 * configuration its solution maps the selection to, plus the solution macros a solution
 * build defines. The TargetPath evaluation always takes this path — MSBuild cannot answer
 * a property through a solution (MSB1063) — and so do the builds that cannot go through
 * the solution (an unreadable solution, a name with a comma).
 */
function directMemberCall(project: ProjectInfo, sel: Selection, config: InvocationConfig, ctx: MemberContext | undefined): MsbuildCall {
  const solutionPath = solutionPathOf(project)!;
  const choice = ctx ? memberConfig(ctx.member, activeCfg(sel), activePlatform(sel)) : undefined;
  return {
    manifest: project.manifestPath,
    configuration: choice?.configuration ?? activeCfg(sel),
    platform: choice?.platform ?? activePlatform(sel),
    properties: [...solutionProperties(solutionPath), ...userProperties(config)],
  };
}

/**
 * How MSBuild builds (and cleans) this project (ADR-026). A member of a solution goes
 * through the solution with its metaproj target, the way Visual Studio builds one project:
 * MSBuild itself then defines the solution macros, maps the solution configuration to the
 * project's, and builds the solution's dependencies first. A solution root and a standalone
 * project are called as themselves.
 */
function buildCall(project: ProjectInfo, sel: Selection, config: InvocationConfig): MsbuildCall {
  const own: MsbuildCall = {
    manifest: project.manifestPath,
    configuration: activeCfg(sel),
    platform: activePlatform(sel),
    properties: userProperties(config),
  };
  if (isSolution(project) || !solutionPathOf(project)) {
    return own;
  }
  const ctx = peekMemberContext(project);
  if (ctx && isTargetable(ctx.member.target)) {
    return { ...own, manifest: ctx.solutionPath, target: ctx.member.target };
  }
  return directMemberCall(project, sel, config, ctx);
}

/** How MSBuild evaluates the built binary's path for this project (run/debug). */
function evalCall(project: ProjectInfo, sel: Selection, config: InvocationConfig): MsbuildCall {
  if (solutionPathOf(project)) {
    return directMemberCall(project, sel, config, peekMemberContext(project));
  }
  return { manifest: project.manifestPath, configuration: activeCfg(sel), platform: activePlatform(sel), properties: userProperties(config) };
}

/**
 * Why the selected solution configuration does not build this member — Visual Studio's
 * Configuration Manager has it unchecked (no Build.0 / `Build Project="false"`), or the
 * configuration does not include it at all. MSBuild would fail with an unrelated
 * "target does not exist" (MSB4057, measured) — VS skips the project; we say why.
 */
function exclusionReason(project: ProjectInfo, sel: Selection, ctx: MemberContext | undefined): string | undefined {
  if (!ctx) {
    return undefined;
  }
  const choice = memberConfig(ctx.member, activeCfg(sel), activePlatform(sel));
  if (choice?.build) {
    return undefined;
  }
  return (
    `'${project.name}' is not built in the solution configuration ${activeCfg(sel)}|${activePlatform(sel)} — ` +
    `tick it in Visual Studio's Configuration Manager, or pick another configuration.`
  );
}

function argsOf(call: MsbuildCall, target?: string): string[] {
  return msbuildBuildArgs(call.manifest, call.configuration, call.platform, call.properties, target ?? call.target);
}

/** The chip lists a project offers: a solution's own for a root and for its members (VS's
 *  Configuration Manager), the project's own for a standalone .vcxproj. Members carry the
 *  former project names as item aliases so stored selections move along (ADR-026). */
async function chipItems(project: ProjectInfo, chip: 'configurations' | 'platforms'): Promise<ChipItem[]> {
  const fallback = chip === 'configurations' ? DEFAULT_CONFIGURATIONS : DEFAULT_PLATFORMS;
  const toItems = (names: string[], aliases: Record<string, string[]> = {}): ChipItem[] =>
    (names.length > 0 ? names : fallback).map((name) => ({ id: name, label: name, aliases: aliases[name] }));
  if (isSolution(project)) {
    const model = await solutionModel(project.manifestPath);
    return toItems(model?.[chip] ?? []);
  }
  const ctx = await memberContext(project);
  if (ctx) {
    return toItems(ctx.model[chip], memberAliases(ctx.model, ctx.member)[chip]);
  }
  return toItems((await vcxprojMeta(project.manifestPath))[chip]);
}

/**
 * C++ (Visual Studio) adapter — MS-022 / ADR-021 / ADR-026. Native `.sln`/`.slnx`/`.vcxproj`
 * projects driven by MSBuild directly (vswhere discovery, PATH fallback) — the same
 * "vscode-free bridge + thin wiring + ProcessExecution + call-time overlay injection"
 * pattern as the other adapters. Detection covers `.vcxproj` (C++) only: a solution's
 * `.csproj` members stay owned by the dotnet adapter (A안), and manifests generated by
 * CMake's VS generator are excluded via the CMakeCache.txt marker. Solutions are hierarchy
 * roots (ADR-019): build on a root builds the whole solution; a member builds through its
 * solution (ADR-026); run/debug apply to member projects. The debugger is cppvsdbg.
 * Effectively Windows-only — elsewhere Doctor shows ❌.
 */
export const vsAdapter: LanguageAdapter = {
  id: 'vs',
  displayName: 'C++ (Visual Studio)',
  actions: { build: true, runRequiresBuild: true, clean: true }, // run = build, then execute TargetPath
  manifestGlobs: ['**/*.sln', '**/*.slnx', '**/*.vcxproj'],
  // Build/run need no extension (ADR-009); cppvsdbg is ensured dynamically on debug.
  requiredExtensions: [],
  canCreateProject: false, // VS projects are created in Visual Studio — no scaffolder (F20)
  configCategories: ['compiler', 'env', 'buildEvent', 'runArgs'],
  optionCatalog: [
    {
      id: MSBUILD_PROPERTIES,
      category: 'compiler',
      label: 'MSBuild properties',
      description:
        'Free-form escape hatch: extra MSBuild properties, one Name=Value per line, written as ' +
        'it would follow /p:. Passed to build, clean and the run/debug path lookup, last — so ' +
        'an entry here overrides what DevSwitcher sets. MSBuild also reads environment ' +
        'variables as properties — set those here too.',
      example: 'PreferredToolArchitecture=x64',
      injectsAs: 'MSBuild /p:<value>',
      docUrl: 'https://learn.microsoft.com/visualstudio/msbuild/msbuild-command-line-reference',
      type: 'stringList',
      injection: 'flag',
    },
  ],

  chips: [
    {
      id: 'profile',
      icon: 'layers',
      label: 'Configuration',
      // The solution's configurations for a root or member, the project's own
      // ProjectConfigurations when standalone; Debug/Release fallback when undeclared.
      listItems: async (project) => chipItems(project, 'configurations'),
      defaultValue: async (project) => {
        const ids = (await chipItems(project, 'configurations')).map((item) => item.id);
        return ids.includes('Debug') ? 'Debug' : ids[0];
      },
    },
    {
      id: 'architecture',
      icon: 'chip',
      label: 'Platform',
      listItems: async (project) => chipItems(project, 'platforms'),
      defaultValue: async (project) => {
        const ids = (await chipItems(project, 'platforms')).map((item) => item.id);
        return ids.includes('x64') ? 'x64' : ids[0];
      },
    },
  ],

  async listProjects(manifests) {
    // CMake's VS generator writes .sln/.slnx/.vcxproj into its build trees — always at or
    // below a CMakeCache.txt. Collect those marker dirs once and filter the candidates
    // (ADR-021), so the CMake adapter stays the sole owner of generated trees.
    const candidates = new Map<string, { uri: vscode.Uri; folder: vscode.WorkspaceFolder; kind: 'sln' | 'slnx' | 'vcxproj' }>();
    for (const uri of manifests) {
      const kind = manifestKind(uri.fsPath);
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      if (!kind || !folder) {
        continue;
      }
      const rel = projectRelPath(uri); // folder-prefixed in multi-root (ADR-025)
      if (!candidates.has(rel)) {
        candidates.set(rel, { uri, folder, kind });
      }
    }
    // Same exclusions as the scan: a marker can only matter below a folder the scan reads,
    // and skipping node_modules / target / user-excluded trees keeps this per-refresh
    // search from walking them (R-5).
    const markers = await vscode.workspace.findFiles('**/CMakeCache.txt', excludeGlob());
    const markerDirs = markers.map((uri) => {
      const rel = projectRelPath(uri); // folder-prefixed in multi-root (ADR-025)
      const idx = rel.lastIndexOf('/');
      return idx === -1 ? '' : rel.slice(0, idx);
    });
    const kept = filterGeneratedManifests([...candidates.keys()], markerDirs);

    const entries: VsManifestEntry[] = [];
    for (const rel of kept) {
      const c = candidates.get(rel);
      if (!c) {
        continue;
      }
      const content = await readManifest(c.uri);
      if (content === undefined) {
        continue; // unreadable — the watcher retries on save
      }
      entries.push({ rel, kind: c.kind, content });
    }

    const contentByRel = new Map(entries.map((e) => [e.rel, e.content]));
    const projects: ProjectInfo[] = [];
    for (const role of classifyVsManifests(entries)) {
      const c = candidates.get(role.rel);
      const content = contentByRel.get(role.rel);
      if (!c || content === undefined) {
        continue;
      }
      if (role.kind === 'vcxproj') {
        vcxprojCache.set(c.uri.fsPath, parseVcxprojMeta(content));
      } else {
        solutionCache.set(c.uri.fsPath, parseSolution(content, role.kind));
      }
      projects.push({
        id: `vs:${role.rel}`,
        name: manifestStem(role.rel),
        adapterId: 'vs',
        manifestPath: c.uri.fsPath,
        workspaceFolder: c.folder,
        parentId: role.role === 'sub' ? `vs:${role.parentRel}` : undefined,
        library: role.library ? true : undefined,
      });
    }
    return projects;
  },

  /** Build task: a member builds through its solution (`MSBuild <sln> /t:<target>`,
   *  ADR-026); a solution root or standalone project as itself. No shell (NFR-002). The
   *  MSBuild path and the solution model are warm (prepareInvocation ran first). */
  createBuildTask(project, sel, config) {
    const execution = new vscode.ProcessExecution(bridge.peekMsbuild(), argsOf(buildCall(project, sel, config)), {
      cwd: dirname(project.manifestPath),
      env: taskEnv(config),
    });
    const definition: vscode.TaskDefinition = { type: VS_TASK_TYPE, action: 'build', projectId: project.id };
    const task = new vscode.Task(
      definition,
      project.workspaceFolder,
      `build ${project.name}`,
      'vs',
      execution,
      ['$msCompile'], // built-in MSVC matcher — no extension dependency (ADR-009)
    );
    task.group = vscode.TaskGroup.Build;
    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Shared,
      clear: true,
    };
    return task;
  },

  /**
   * A `.vcxproj` inside a solution can be cleaned alone or with the whole solution; a
   * solution itself has only the one scope (B-4). "This project only" is Visual Studio's
   * Project Only → Clean Only: the project itself in its solution context (mapped
   * configuration + solution macros), so it removes exactly what the build wrote. It does
   * not go through the solution — `<target>:Clean` there also cleans every project the
   * member depends on (measured, ADR-026).
   */
  async cleanScopes(project, sel) {
    const cfg = `${activeCfg(sel)}|${activePlatform(sel)}`;
    if (isSolution(project)) {
      return [
        {
          id: 'all',
          label: `Clean ${project.name}`,
          description: `MSBuild /t:Clean (${cfg})`,
          detail: 'Cleans every project in the solution for the selected configuration.',
        },
      ];
    }
    const scopes: CleanScope[] = [
      {
        id: 'project',
        label: `Clean ${project.name}`,
        description: `MSBuild "${basename(project.manifestPath)}" /t:Clean (${cfg})`,
        detail: 'Cleans this project only — not the projects it depends on.',
      },
    ];
    const solution = solutionPathOf(project);
    if (solution) {
      scopes.push({
        id: 'all',
        label: `Clean the whole solution`,
        description: `MSBuild "${basename(solution)}" /t:Clean (${cfg})`,
        detail: 'Cleans every project in the solution, not just this one.',
      });
    }
    return scopes;
  },

  /** `MSBuild … /t:Clean` for the chosen scope with the build's own properties (B-4). */
  async createCleanTask(project, sel, config, scopeId) {
    let args: string[];
    if (scopeId === 'all') {
      // The whole solution: a member's chips already name the solution configuration.
      const manifest = solutionPathOf(project) ?? project.manifestPath;
      args = msbuildBuildArgs(manifest, activeCfg(sel), activePlatform(sel), userProperties(config), 'Clean');
    } else {
      // This project only, in its solution context — the same call the path lookup uses.
      await memberContext(project); // warm the solution model for the sync call below
      args = argsOf(evalCall(project, sel, config), 'Clean');
    }
    const execution = new vscode.ProcessExecution(bridge.peekMsbuild(), args, {
      cwd: dirname(project.manifestPath),
      env: taskEnv(config),
    });
    const definition: vscode.TaskDefinition = { type: VS_TASK_TYPE, action: 'clean', projectId: project.id };
    const task = new vscode.Task(
      definition,
      project.workspaceFolder,
      `clean ${project.name}`,
      'vs',
      execution,
      ['$msCompile'],
    );
    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Shared,
      clear: true,
    };
    return task;
  },

  // No buildTreeDirs on purpose. MSBuild output goes to $(Platform)/$(Configuration)
  // per project plus a solution-level directory, all of it redirectable by properties we
  // do not evaluate here. Guessing which directories those are is exactly the path
  // guessing DD-05 forbids, and the cost of guessing wrong is a deleted directory. Clean
  // covers the real need; deleting a VS build tree stays a manual job.

  /** Run task: execute the evaluated TargetPath directly. The path comes from the warm
   *  eval cache (prepareInvocation ran; the orchestrator built first via runRequiresBuild). */
  createRunTask(project, sel, config) {
    if (isSolution(project)) {
      // Unreachable through Run (validateAction vetoes first); guards the command preview.
      throw new DevSwitcherError('EXECUTABLE_NOT_FOUND', `A solution has no single runnable project.`);
    }
    const call = evalCall(project, sel, config);
    const exe = bridge.peekTargetPath(call.manifest, call.configuration, call.platform, call.properties);
    if (!exe) {
      throw new DevSwitcherError(
        'EXECUTABLE_NOT_FOUND',
        `No built executable path for ${project.name} — build first (run/debug path evaluation needs MSBuild 17.8+).`,
      );
    }
    const execution = new vscode.ProcessExecution(exe, config.runArgs ?? [], {
      cwd: dirname(project.manifestPath),
      env: taskEnv(config),
    });
    const definition: vscode.TaskDefinition = { type: VS_TASK_TYPE, action: 'run', projectId: project.id };
    const task = new vscode.Task(definition, project.workspaceFolder, `run ${project.name}`, 'vs', execution);
    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Shared,
      clear: true,
    };
    return task;
  },

  /** Debug config (§7.4): MSVC toolchain by definition → cppvsdbg via the C/C++ extension
   *  (ensured dynamically, like CMake). The orchestrator builds first (debugRequiresBuild). */
  async createDebugConfig(project, sel, config) {
    const available = await ensureExtension(
      CPPTOOLS_EXTENSION,
      'Debugging Visual Studio C++ projects needs the C/C++ extension (cpptools). Install it?',
    );
    if (!available) {
      throw new DevSwitcherError('EXTENSION_MISSING', `Debugger extension ${CPPTOOLS_EXTENSION} is required.`);
    }
    const program = await this.resolveExecutable(project, sel, config);
    return {
      type: 'cppvsdbg',
      request: 'launch',
      name: `Debug ${project.name}`,
      program,
      args: config.runArgs ?? [],
      cwd: dirname(project.manifestPath),
    };
  },

  /** Locate MSBuild, load the member's solution, stop a build the solution configuration
   *  does not include (ADR-026), and warm the TargetPath eval cache (§7.3/§7.4). An eval
   *  failure (older MSBuild) is swallowed here — build still works; run/debug surface their
   *  own guidance error when the path stays unresolved. */
  async prepareInvocation(project, sel, config) {
    const status = await bridge.checkToolchain();
    if (!status.ok) {
      throw new DevSwitcherError(
        'MSBUILD_NOT_FOUND',
        'MSBuild was not found. Install Visual Studio (or Build Tools) with the C++ workload — see Doctor.',
      );
    }
    const reason = exclusionReason(project, sel, await memberContext(project));
    if (reason) {
      throw new DevSwitcherError('VS_NOT_IN_CONFIGURATION', reason);
    }
    if (!isSolution(project) && project.library !== true) {
      const call = evalCall(project, sel, config);
      try {
        await bridge.evalTargetPath(call.manifest, call.configuration, call.platform, call.properties);
      } catch {
        // Evaluation-only failure (e.g. MSBuild < 17.8) must not block plain builds.
      }
    }
  },

  /** Solutions build everything but never run/debug; library projects build only (ADR-019
   *  — the Visual Studio behaviour). The orchestrator toasts the returned reason — kept
   *  short: info toasts render one line and truncate (F5 feedback, session #017). */
  async validateAction(action, project) {
    const verb = action === 'run' ? 'run' : 'debug';
    if (isSolution(project)) {
      return `A solution builds only — pick a project to ${verb}.`;
    }
    const meta = await vcxprojMeta(project.manifestPath);
    if (meta.libraryKind) {
      return `'${project.name}' is a ${meta.libraryKind} — build only.`;
    }
    return undefined;
  },

  /** The built executable path — MSBuild's own evaluation of TargetPath (no path guessing,
   *  KB #8/DD-05), in the member's solution context. §7.4 builds first, so it exists. */
  async resolveExecutable(project, sel, config) {
    if (isSolution(project)) {
      throw new DevSwitcherError('EXECUTABLE_NOT_FOUND', `A solution has no single runnable project.`); // E6
    }
    await memberContext(project); // warm the solution model for evalCall
    const call = evalCall(project, sel, config);
    const exe = await bridge.evalTargetPath(call.manifest, call.configuration, call.platform, call.properties);
    if (!exe) {
      throw new DevSwitcherError('EXECUTABLE_NOT_FOUND', `No executable artifact for ${project.name}.`); // E6
    }
    return exe;
  },

  createProject: () => notImplemented('vs.createProject', 'MS-022'), // canCreateProject=false keeps it out of the wizard

  // Clears the MSBuild probe + TargetPath evals + parsed manifests so a freshly installed
  // VS / edited manifest re-discovers on Rescan. Must not throw (invalidateAll).
  invalidateCache: (_project) => {
    vcxprojCache.clear();
    solutionCache.clear();
    bridge.invalidateCache();
  },

  // F19 (§13.5) — probe MSBuild (critical). Absent (including every non-Windows host) →
  // Doctor ❌ + the E1 warning chip; the fix is a VS / Build Tools install (tier 2).
  collectDiagnostics: async (): Promise<DiagnosticProbe[]> => {
    const tc = await bridge.checkToolchain();
    return [
      {
        id: 'msbuild',
        label: 'MSBuild',
        severity: 'critical',
        present: tc.ok,
        detail: tc.version ? `MSBuild ${tc.version}` : tc.msbuild,
        tier: 2,
        resolution: { kind: 'openUrl', url: 'https://visualstudio.microsoft.com/downloads/' },
      },
    ];
  },
};
