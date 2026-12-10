import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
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
  cmakeCacheGenerator,
  describePropertyLine,
  describeVcxprojType,
  effectiveConfiguration,
  filterGeneratedManifests,
  invalidMsbuildProperties,
  manifestStem,
  mayHoldGeneratedVsFiles,
  memberUserProperties,
  msbuildArgv,
  msbuildBuildArgs,
  needsWholeResponseFile,
  parseVcxprojConfigurations,
  responseDirProblem,
  responseFile,
  solutionContextProperties,
  solutionMacrosIn,
  solutionProperties,
  standaloneMacroValue,
  userMsbuildProperties,
} from './vsBridge';
import {
  SolutionMember,
  SolutionModel,
  defaultPair,
  findMember,
  findPair,
  memberAliases,
  memberConfig,
  parseSolution,
  solutionConfigurationContents,
  solutionTarget,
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
  /** Declared `cfg|plat` combinations (chip defaults that exist together, R26-05). */
  pairs: string[];
  /** 'static library' / 'dynamic library' … for library vcxprojs; undefined = runnable. */
  libraryKind?: string;
  /** Solution macros the project file reads itself (`SolutionDir` …) — ADR-029 warning. */
  solutionMacros: string[];
}

/** A parsed solution and the file stamp it was read at (R26-10: a build right after a
 *  save must not use the model from before it, ahead of the watcher's debounced rescan). */
interface SolutionEntry {
  model: SolutionModel;
  stamp?: string;
}

const vcxprojCache = new Map<string, VcxprojMeta>(); // vcxproj fsPath → meta
const solutionCache = new Map<string, SolutionEntry>(); // .sln/.slnx fsPath → model
const warnedFallbacks = new Set<string>(); // project id + reason, warned once per session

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
  return {
    ...parseVcxprojConfigurations(content),
    libraryKind: describeVcxprojType(content),
    solutionMacros: solutionMacrosIn(content),
  };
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

/** A file's modification stamp (mtime + size); undefined when it cannot be stat'ed. Sync on
 *  purpose: the synchronous task builders check it too (R28-07). MSBuild reads the same
 *  local file, so the stamp comes from where the build will read it. */
function fileStamp(uri: vscode.Uri): string | undefined {
  try {
    // ctime too, at full precision: a save that keeps the size and has its mtime set back
    // (a tool restoring timestamps) still changes the change time (R30-06).
    const stat = statSync(uri.fsPath);
    return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  } catch {
    return undefined;
  }
}

/** A solution's model, re-read from disk when the file changed since it was parsed (or on
 *  a cold cache); undefined when unreadable. Costs one stat when nothing changed. */
async function solutionModel(path: string): Promise<SolutionModel | undefined> {
  const cached = solutionCache.get(path);
  const kind = solutionKind(path);
  if (!kind) {
    return cached?.model;
  }
  const uri = vscode.Uri.file(path);
  const stamp = fileStamp(uri);
  if (cached && (stamp === undefined || stamp === cached.stamp)) {
    return cached.model;
  }
  const content = await readManifest(uri);
  if (content === undefined) {
    return cached?.model;
  }
  const model = parseSolution(content, kind);
  solutionCache.set(path, { model, stamp });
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

/** memberContext from the cache as it is — no stat, no read (createRunTask, which the
 *  settings preview calls on every edit, R34-04). */
function cachedMemberContext(project: ProjectInfo): MemberContext | undefined {
  const solutionPath = isSolution(project) ? undefined : solutionPathOf(project);
  return solutionPath ? contextFrom(project, solutionPath, solutionCache.get(solutionPath)?.model) : undefined;
}

/** Sync peek of memberContext from the cache (the sync task builders; listProjects and
 *  prepareInvocation fill it). */
function peekMemberContext(project: ProjectInfo): MemberContext | undefined {
  const solutionPath = isSolution(project) ? undefined : solutionPathOf(project);
  return solutionPath ? contextFrom(project, solutionPath, freshCachedSolution(solutionPath)) : undefined;
}

/**
 * The cached solution model, re-read synchronously when the file changed since — for the
 * synchronous task builders. A pre-build event runs between prepareInvocation and the
 * build task, and may save the solution (R28-07): the task must name the saved member,
 * not the one prepareInvocation saw. Costs one stat when nothing changed.
 */
function freshCachedSolution(path: string): SolutionModel | undefined {
  const cached = solutionCache.get(path);
  const kind = solutionKind(path);
  if (!cached || !kind) {
    return cached?.model;
  }
  const stamp = fileStamp(vscode.Uri.file(path));
  if (stamp === undefined || stamp === cached.stamp) {
    return cached.model;
  }
  try {
    const model = parseSolution(readFileSync(path, 'utf8'), kind);
    solutionCache.set(path, { model, stamp });
    return model;
  } catch {
    return cached.model; // unreadable this instant — keep what we had
  }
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
  /** Properties for DevSwitcher's own response file (the solution configuration XML) —
   *  never user input; the file is written only when MSBuild is about to run (argsOf /
   *  evalTargetPath), not when a call is assembled (R34-04). */
  responseProperties?: string[];
  /** Solution metaproj target that builds just this member (`Libs\My_Lib`). */
  target?: string;
}

/** The solution configuration a selection builds — chips, overridden by the user's own
 *  `Configuration=` / `Platform=` properties (R26-04). */
function effectiveSolutionConfig(sel: Selection, config: InvocationConfig): { configuration: string; platform: string } {
  return effectiveConfiguration(activeCfg(sel), activePlatform(sel), userProperties(config));
}

/**
 * A member .vcxproj called directly, in its solution's context (ADR-026): what a solution
 * build hands it — the project configuration the solution maps the *effective* solution
 * configuration to, `BuildingSolutionFile`, `CurrentSolutionConfigurationContents` and the
 * solution macros (R26-02) — then the user's properties except Configuration/Platform,
 * which in a solution build select the solution configuration and do not reach the
 * project as such (R26-04). The TargetPath evaluation always takes this path — MSBuild
 * cannot answer a property through a solution (MSB1063) — and so do "this project only"
 * Clean and the builds that cannot go through the solution (an unreadable solution, a
 * name MSBuild offers no target for). An unreadable solution leaves only the macros.
 */
function directMemberCall(project: ProjectInfo, sel: Selection, config: InvocationConfig, ctx: MemberContext | undefined): MsbuildCall {
  const solutionPath = solutionPathOf(project)!;
  const effective = effectiveSolutionConfig(sel, config);
  const choice = ctx ? memberConfig(ctx.member, effective.configuration, effective.platform) : undefined;
  const context = ctx
    ? solutionContextProperties(
        solutionPath,
        solutionConfigurationContents(ctx.model, effective.configuration, effective.platform, (path) =>
          resolve(dirname(solutionPath), path),
        ),
      )
    : { properties: solutionProperties(solutionPath), responseProperties: [] };
  return {
    manifest: project.manifestPath,
    configuration: choice?.configuration ?? effective.configuration,
    platform: choice?.platform ?? effective.platform,
    properties: [...context.properties, ...memberUserProperties(userProperties(config))],
    responseProperties: context.responseProperties,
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
  const target = ctx ? solutionTarget(ctx.member, 'build') : undefined;
  if (ctx && target) {
    return { ...own, manifest: ctx.solutionPath, target };
  }
  return directMemberCall(project, sel, config, ctx);
}

/**
 * Why a member builds on its own instead of through its solution (MS-024 risk table:
 * say so rather than silently losing the solution's mapping and dependencies, R26-07).
 * undefined when it goes through the solution, or is not a member.
 */
function fallbackReason(project: ProjectInfo, ctx: MemberContext | undefined): string | undefined {
  const solutionPath = isSolution(project) ? undefined : solutionPathOf(project);
  if (!solutionPath) {
    return undefined;
  }
  if (!ctx) {
    return (
      `'${project.name}' was not found in ${basename(solutionPath)} (unreadable or unexpected solution file) — ` +
      `building the project on its own with the solution's macros; solution dependencies are not built.`
    );
  }
  if (!solutionTarget(ctx.member, 'build')) {
    return (
      `MSBuild has no solution target for '${project.name}' (its name has a comma or matches one of the ` +
      `solution's own targets) — building the project on its own in its solution's context; ` +
      `solution dependencies are not built.`
    );
  }
  return undefined;
}

/**
 * Why a .vcxproj that no solution lists may not build the way Visual Studio builds it
 * (ADR-029): it reads solution macros itself, and outside a solution MSBuild sets
 * `$(SolutionDir)` to the project's own folder, `$(SolutionExt)` to `.sln` and the others to
 * `*Undefined*` (measured, MSBuild 18 — R76-03) — imports named after the solution are
 * skipped, paths built from it point elsewhere. Warned, not blocked: some projects mean it.
 */
async function standaloneReason(project: ProjectInfo): Promise<string | undefined> {
  if (isSolution(project) || solutionPathOf(project)) {
    return undefined;
  }
  const macros = (await vcxprojMeta(project.manifestPath)).solutionMacros;
  if (macros.length === 0) {
    return undefined;
  }
  const values = macros.map((m) => `$(${m}) = ${standaloneMacroValue(m)}`).join(', ');
  return (
    `'${project.name}' uses solution macros, but no solution in the workspace lists it — it builds on ` +
    `its own, where MSBuild sets ${values}. If it belongs to a .sln, open a folder that holds both and ` +
    `check that devSwitcher.scan.exclude does not hide the solution.`
  );
}

/** How MSBuild evaluates the built binary's path for this project (run/debug). `ctx` is the
 *  member's solution context as the caller loaded it (undefined: standalone, or unreadable). */
function evalCall(project: ProjectInfo, sel: Selection, config: InvocationConfig, ctx: MemberContext | undefined): MsbuildCall {
  if (solutionPathOf(project)) {
    return directMemberCall(project, sel, config, ctx);
  }
  return { manifest: project.manifestPath, configuration: activeCfg(sel), platform: activePlatform(sel), properties: userProperties(config) };
}

/**
 * Why the effective solution configuration (chips + the user's Configuration/Platform
 * properties, R26-04) cannot build this project: the solution has no such configuration
 * (R26-05), it does not include the member, or Visual Studio's Configuration Manager has
 * the member unchecked (no Build.0 / `Build Project="false"`). MSBuild would fail with an
 * unrelated "target does not exist" (MSB4057, measured) or MSB4126 — VS skips the project;
 * we say why. Applies to build and to "this project only" Clean (R26-09).
 */
function exclusionReason(
  project: ProjectInfo,
  sel: Selection,
  config: InvocationConfig,
  model: SolutionModel | undefined,
  member: SolutionMember | undefined,
): string | undefined {
  if (!model) {
    return undefined;
  }
  const { configuration, platform } = effectiveSolutionConfig(sel, config);
  const label = `${configuration}|${platform}`;
  if (model.pairs.length > 0 && !findPair(model, configuration, platform)) {
    return `The solution has no configuration ${label} — pick another configuration or platform.`;
  }
  if (!member) {
    return undefined; // the solution root itself: every project the configuration builds
  }
  const choice = memberConfig(member, configuration, platform);
  if (!choice) {
    return (
      `'${project.name}' is not part of the solution configuration ${label} — ` +
      `add it in Visual Studio's Configuration Manager, or pick another configuration.`
    );
  }
  if (!choice.build) {
    return (
      `'${project.name}' is not built in the solution configuration ${label} — ` +
      `tick it in Visual Studio's Configuration Manager, or pick another configuration.`
    );
  }
  return undefined;
}

/** exclusionReason for a project, loading (and refreshing) its solution first. */
async function exclusionFor(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<string | undefined> {
  if (isSolution(project)) {
    return exclusionReason(project, sel, config, await solutionModel(project.manifestPath), undefined);
  }
  const ctx = await memberContext(project);
  return exclusionReason(project, sel, config, ctx?.model, ctx?.member);
}

/** Shown in a preview where a response file would be passed (TaskOptions.preview). */
const PREVIEW_RESPONSE_FILE = '<response file>';

/**
 * The argv of a call: for a task that runs, its response file written (R32-07) and every
 * argument MSBuild would split moved into a quoted response file (msbuildArgv, R34-01 ·
 * R34-05). For a preview nothing is written (R36-06): the arguments as MSBuild will read
 * them, with a placeholder where DevSwitcher's response file goes.
 */
function argsOf(call: MsbuildCall, target?: string, preview = false): string[] {
  const hasResponse = (call.responseProperties?.length ?? 0) > 0;
  const files = !hasResponse ? [] : preview ? [PREVIEW_RESPONSE_FILE] : [responseFile(call.responseProperties!)];
  const args = msbuildBuildArgs(call.manifest, call.configuration, call.platform, call.properties, target ?? call.target, files);
  return preview ? args : msbuildArgv(args);
}

/** Whether running `call` writes a response file — DevSwitcher's own or msbuildArgv's. */
function writesResponseFile(call: MsbuildCall): boolean {
  return (call.responseProperties?.length ?? 0) > 0 || needsWholeResponseFile(argsOf(call, undefined, true));
}

/**
 * The run path prepareRun found, per project, with the request it was found for (R36-03):
 * a watcher or Rescan clearing the caches while the evaluation ran left createRunTask
 * unable to rebuild the same key, so Run reported "no executable" right after a successful
 * lookup. The answer travels with the request instead: the run task that follows takes it
 * once (and drops it), a preview never reads it (R38-04). It is not a cache, so
 * invalidateCache leaves it.
 */
const preparedRuns = new Map<string, { request: string; exe: string }>();

/** The selection and overlay a run was prepared for — what createRunTask must match. */
function runRequest(sel: Selection, config: InvocationConfig): string {
  return JSON.stringify([sel.values, config]);
}

/**
 * Stop on a settings-page MSBuild property line that is not `Name=Value` with a valid name
 * — the same for Build, Run, Debug and Clean (R30-09), and before any MSBuild runs, so an
 * imported line cannot act as anything but a property (R30-01).
 */
function assertValidUserProperties(config: InvocationConfig): void {
  const invalid = invalidMsbuildProperties(config.compiler?.[MSBUILD_PROPERTIES]);
  if (invalid.length > 0) {
    throw new DevSwitcherError(
      'VS_INVALID_PROPERTY',
      'MSBuild properties must be Name=Value, one per line, with a name of letters, digits, _ and - ' +
        `and no line breaks or other control characters (write %0A) — fix ${invalid
          .map((line) => `'${describePropertyLine(line)}'`)
          .join(', ')} on the settings page.`,
    );
  }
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

/** The combinations a project's chips can name together: the solution's for a root or a
 *  member, the project's own declared ones when standalone. */
async function chipPairs(project: ProjectInfo): Promise<{ configurations: string[]; platforms: string[]; pairs: string[] } | undefined> {
  if (isSolution(project)) {
    return solutionModel(project.manifestPath);
  }
  return (await memberContext(project))?.model ?? (await vcxprojMeta(project.manifestPath));
}

/**
 * Seed values that exist together (R26-05): Debug and x64 when the solution (or project)
 * has `Debug|x64`, otherwise an existing combination — not two independent defaults the
 * solution never pairs (`Debug|x86` + `Release|x64` would seed `Debug|x64`). Each follows
 * the other when that one is already stored — the platform the configuration, and the
 * configuration the platform (R28-08).
 */
async function chipDefault(project: ProjectInfo, chip: 'profile' | 'architecture', sel?: Selection): Promise<string | undefined> {
  const known = await chipPairs(project);
  if (known && known.pairs.length > 0) {
    const stored = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
    const pair = defaultPair(
      known,
      chip === 'architecture' ? { configuration: stored(sel?.values.profile) } : { platform: stored(sel?.values.architecture) },
    );
    return chip === 'profile' ? pair.configuration : pair.platform;
  }
  const ids = (await chipItems(project, chip === 'profile' ? 'configurations' : 'platforms')).map((item) => item.id);
  const preferred = chip === 'profile' ? 'Debug' : 'x64';
  return ids.includes(preferred) ? preferred : ids[0];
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
        'Free-form escape hatch: extra MSBuild properties, one Name=Value per line. The value ' +
        'is taken as written, ; and , included (DefineConstants=A;B is one property); %XX is ' +
        "MSBuild's escape; each line is trimmed (write %20 for an outer space), and a line " +
        'that is not Name=Value stops build, run and clean. Passed to build, clean and the ' +
        'run/debug path lookup, last — so an ' +
        'entry here overrides what DevSwitcher sets. In a solution, Configuration= and ' +
        'Platform= pick the solution configuration. MSBuild also reads environment variables ' +
        'as properties — set those here too.',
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
      defaultValue: async (project, opts) => chipDefault(project, 'profile', opts?.selection),
    },
    {
      id: 'architecture',
      icon: 'chip',
      label: 'Platform',
      listItems: async (project) => chipItems(project, 'platforms'),
      defaultValue: async (project, opts) => chipDefault(project, 'architecture', opts?.selection),
    },
  ],

  async listProjects(manifests) {
    // CMake's VS generator writes .sln/.slnx/.vcxproj into its build trees — always at or
    // below a CMakeCache.txt. Collect those marker dirs once and drop what CMake generated
    // there (ADR-021), so the CMake adapter stays the sole owner of generated trees; a
    // hand-written solution in such a tree stays (judged by content, ADR-029).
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
    const found = await vscode.workspace.findFiles('**/CMakeCache.txt', excludeGlob());
    // Only trees a Visual Studio generator wrote can hold generated VS files (R76-01): a
    // Ninja or Makefile tree's hand-written solutions are not judged at all.
    const markers: vscode.Uri[] = [];
    for (const uri of found) {
      const cache = await readManifest(uri);
      if (mayHoldGeneratedVsFiles(cache === undefined ? undefined : cmakeCacheGenerator(cache))) {
        markers.push(uri);
      }
    }
    const markerDirs = markers.map((uri) => {
      const rel = projectRelPath(uri); // folder-prefixed in multi-root (ADR-025)
      const idx = rel.lastIndexOf('/');
      return idx === -1 ? '' : rel.slice(0, idx);
    });
    // Stamps are taken before any read (the filter reads solutions too): a save in between
    // leaves an older stamp, so the next build re-reads (R26-10).
    const stamps = new Map<string, string | undefined>();
    for (const [rel, c] of candidates) {
      if (c.kind !== 'vcxproj') {
        stamps.set(rel, fileStamp(c.uri));
      }
    }
    const { kept, contents } = await filterGeneratedManifests(
      [...candidates.keys()],
      markerDirs,
      async (rel) => {
        const c = candidates.get(rel);
        return c ? readManifest(c.uri) : undefined;
      },
      { ignoreCase: process.platform === 'win32' },
    );

    const entries: VsManifestEntry[] = [];
    for (const rel of kept) {
      const c = candidates.get(rel);
      if (!c) {
        continue;
      }
      const content = contents.get(rel) ?? (await readManifest(c.uri));
      if (content === undefined) {
        continue; // unreadable — the watcher retries on save
      }
      entries.push({ rel, kind: c.kind, content });
    }

    const contentByRel = new Map(entries.map((e) => [e.rel, e.content]));
    const projects: ProjectInfo[] = [];
    for (const role of classifyVsManifests(entries, { ignoreCase: process.platform === 'win32' })) {
      const c = candidates.get(role.rel);
      const content = contentByRel.get(role.rel);
      if (!c || content === undefined) {
        continue;
      }
      if (role.kind === 'vcxproj') {
        vcxprojCache.set(c.uri.fsPath, parseVcxprojMeta(content));
      } else {
        solutionCache.set(c.uri.fsPath, { model: parseSolution(content, role.kind), stamp: stamps.get(role.rel) });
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
   *  MSBuild path and the solution model are warm (prepareInvocation ran first). A preview
   *  task writes no response file (R36-06). */
  createBuildTask(project, sel, config, options) {
    const args = argsOf(buildCall(project, sel, config), undefined, options?.preview === true);
    const execution = new vscode.ProcessExecution(bridge.peekMsbuild(), args, {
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
    assertValidUserProperties(config); // the same stop as Build/Run/Debug (R30-09)
    let args: string[];
    if (scopeId === 'all') {
      // The whole solution: a member's chips already name the solution configuration.
      const manifest = solutionPathOf(project) ?? project.manifestPath;
      args = msbuildArgv(msbuildBuildArgs(manifest, activeCfg(sel), activePlatform(sel), userProperties(config), 'Clean'));
    } else {
      // This project only, in its solution context — the same call the path lookup uses
      // (R26-02). A solution configuration that does not build the member stops here, as
      // the build does (R26-09). BuildProjectReferences=false keeps MSBuild's
      // CleanReferencedProjects from cleaning the project's ProjectReferences too: this
      // scope promises "not the projects it depends on" (VS's Project Only → Clean Only).
      const reason = await exclusionFor(project, sel, config); // also refreshes the solution model
      if (reason) {
        throw new DevSwitcherError('VS_NOT_IN_CONFIGURATION', reason);
      }
      const call = evalCall(project, sel, config, peekMemberContext(project));
      args = argsOf({ ...call, properties: [...call.properties, 'BuildProjectReferences=false'] }, 'Clean');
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

  /**
   * Run task: execute the evaluated TargetPath directly. The path comes from the eval cache
   * only — prepareRun evaluated it just before, after the build and its pre-build events, so
   * it is the context the build used (R30-03). Reads memory only — no MSBuild, no stat, no
   * file written: it is synchronous, and the settings-page preview calls it on every edit
   * (R32-02 · R34-04). A preview shows a run line once a Run or Debug evaluated that context.
   */
  createRunTask(project, sel, config, options) {
    if (isSolution(project)) {
      // Unreachable through Run (validateAction vetoes first); guards the command preview.
      throw new DevSwitcherError('EXECUTABLE_NOT_FOUND', `A solution has no single runnable project.`);
    }
    // A run task to start takes what prepareRun found for this very request, once (R36-03);
    // a preview never does — it shows the latest evaluation of the context, which a later
    // Debug may have renewed (R38-04).
    let exe: string | undefined;
    if (options?.preview !== true) {
      const prepared = preparedRuns.get(project.id);
      preparedRuns.delete(project.id);
      exe = prepared?.request === runRequest(sel, config) ? prepared.exe : undefined;
    }
    if (!exe) {
      const call = evalCall(project, sel, config, cachedMemberContext(project));
      exe = bridge.peekTargetPath(call.manifest, call.configuration, call.platform, call.properties, call.responseProperties);
    }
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

  /** Locate MSBuild, load the member's solution and stop a build the solution configuration
   *  does not include (ADR-026). No path evaluation here any more: prepareRun and
   *  resolveExecutable evaluate after the build, when the result can be trusted (R34-02). */
  async prepareInvocation(project, sel, config) {
    const status = await bridge.checkToolchain();
    if (!status.ok) {
      throw new DevSwitcherError(
        'MSBUILD_NOT_FOUND',
        'MSBuild was not found. Install Visual Studio (or Build Tools) with the C++ workload — see Doctor.',
      );
    }
    assertValidUserProperties(config);
    // Loads the member's solution, re-reading it if it changed since the last scan (R26-10).
    const reason = await exclusionFor(project, sel, config);
    if (reason) {
      throw new DevSwitcherError('VS_NOT_IN_CONFIGURATION', reason);
    }
    const fallback =
      fallbackReason(project, peekMemberContext(project)) ?? (await standaloneReason(project));
    if (fallback && !warnedFallbacks.has(`${project.id}\0${fallback}`)) {
      warnedFallbacks.add(`${project.id}\0${fallback}`);
      void vscode.window.showWarningMessage(`DevSwitcher: ${fallback}`);
    }
    // Nothing here writes a response file, so a blocked temp folder cannot stop a build that
    // goes through the solution and needs none (R30-05). A build that does need one, from a
    // temp folder MSBuild cannot be handed, stops here with the cause (R36-02) rather than
    // failing in MSBuild with MSB1022 on every retry.
    const problem = writesResponseFile(buildCall(project, sel, config)) ? responseDirProblem() : undefined;
    if (problem) {
      throw new DevSwitcherError('VS_TEMP_PATH', problem);
    }
  },

  /**
   * Evaluate the binary's path right before the run task is made (R32-02 · R32-03): after
   * the build and its pre-build events, so a solution or property sheet a pre-build event
   * saved is the one evaluated (R30-03 · R34-02 — always a new evaluation), and
   * asynchronously, so it never blocks the extension host. A watcher or Rescan that cleared
   * the caches during the build costs a fresh MSBuild probe here, not a false "no
   * executable". A real failure (MSBuild gone, MSBuild older than 17.8) surfaces as itself.
   */
  async prepareRun(project, sel, config) {
    preparedRuns.delete(project.id);
    const exe = await this.resolveExecutable(project, sel, config);
    preparedRuns.set(project.id, { request: runRequest(sel, config), exe }); // for createRunTask (R36-03)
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
    assertValidUserProperties(config); // an evaluation is an MSBuild call too (R32-01)
    // The solution as saved now (re-read if it changed), then MSBuild's answer for it — never
    // a remembered one: the build may have changed what the project imports (R34-02).
    const call = evalCall(project, sel, config, await memberContext(project));
    const exe = await bridge.evalTargetPath(call.manifest, call.configuration, call.platform, call.properties, call.responseProperties);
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
