/**
 * Solution model for the Visual Studio adapter (ADR-026) — pure, `vscode`-free.
 *
 * A member `.vcxproj` is built through its solution (`MSBuild <sln> /t:<target>`), the way
 * Visual Studio builds one project. That needs three answers this module reads from the
 * `.sln` / `.slnx` text, each matching what MSBuild itself does (measured on MSBuild 18,
 * 2026-11-27, from the generated `.metaproj`):
 *   1. the member's target name in the solution metaproj (msbuildTargetName),
 *   2. which project configuration/platform a solution configuration builds it with, and
 *      whether that configuration builds it at all (memberConfig),
 *   3. the solution's own configurations and platforms (the member's chip lists).
 *
 * Parsing is regex-based like the rest of the bridge (ADR-009, Node built-ins only).
 */

export type SolutionKind = 'sln' | 'slnx';

/** What one solution configuration builds a member with. */
export interface ProjectConfigChoice {
  configuration: string;
  platform: string;
  /** false = the solution configuration does not build this project (unchecked in VS's
   *  Configuration Manager). MSBuild then has no usable target for it. */
  build: boolean;
}

/** `.slnx` mapping rule (`<BuildType|Platform|Build Solution="cfg|plat" Project="…"/>`). */
interface SlnxRule {
  configuration: string; // '*' = any
  platform: string; // '*' = any
  value: string;
}

/** How a member maps solution configurations to its own. */
type MemberMapping =
  | { kind: 'table'; entries: Record<string, { project: string; build: boolean }> } // .sln
  | { kind: 'rules'; buildType: SlnxRule[]; platform: SlnxRule[]; build: SlnxRule[] }; // .slnx

/** One project referenced by a solution. */
export interface SolutionMember {
  /** Solution-relative path as written, normalized to '/' (compare with resolveSlnRef). */
  path: string;
  /** Target name in the solution metaproj: `Folder\Sub\Name`, cleansed (ADR-026). */
  target: string;
  mapping: MemberMapping;
}

export interface SolutionModel {
  kind: SolutionKind;
  configurations: string[];
  platforms: string[];
  members: SolutionMember[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Target names — MSBuild's own rule (measured, ADR-026)
// ─────────────────────────────────────────────────────────────────────────────

/** Characters MSBuild replaces with `_` in a solution target name. Measured: everything
 *  else (space , + # ! [ ] { } ~ &) is kept as is. */
const CLEANSED = /[%$@;.()']/g;

/** One name segment (project or solution folder) as MSBuild writes it in a target name. */
export function cleanseName(name: string): string {
  return name.replace(CLEANSED, '_');
}

/** `Folder\Sub\Project` with every segment cleansed — the metaproj target that builds the
 *  project; `<target>:Clean` cleans it. */
export function msbuildTargetName(folders: readonly string[], name: string): string {
  return [...folders, name].map(cleanseName).join('\\');
}

/** Whether a target name can be passed to `/t:`. MSBuild splits `/t:` on `;` and `,` —
 *  `;` is already cleansed, but a `,` in a project name survives and cannot be targeted. */
export function isTargetable(target: string): boolean {
  return !target.includes(',');
}

// ─────────────────────────────────────────────────────────────────────────────
// Parsing
// ─────────────────────────────────────────────────────────────────────────────

const SOLUTION_FOLDER_TYPE = '{2150E333-8FDC-42A3-9474-1A3956D46DE8}';

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) {
    list.push(value);
  }
}

/** Decode the five predefined XML entities (attribute values in `.slnx`). */
function xmlDecode(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(tag);
  return m ? xmlDecode(m[1]) : undefined;
}

/** Parse a `.sln` or `.slnx` into the model ADR-026 needs. Oddly-shaped files degrade to
 *  fewer members (a member not found here keeps the direct project build). */
export function parseSolution(content: string, kind: SolutionKind): SolutionModel {
  return kind === 'sln' ? parseSln(content) : parseSlnx(content);
}

function parseSln(content: string): SolutionModel {
  interface Entry {
    type: string;
    name: string;
    path: string;
    guid: string;
  }
  const entries: Entry[] = [];
  const projectRe = /^Project\("(\{[^}]*\})"\)\s*=\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"(\{[^}]*\})"/gm;
  for (let m = projectRe.exec(content); m; m = projectRe.exec(content)) {
    entries.push({ type: m[1].toUpperCase(), name: m[2], path: m[3], guid: m[4].toUpperCase() });
  }
  const byGuid = new Map(entries.map((e) => [e.guid, e]));

  // NestedProjects: `{child} = {parent}` — the solution-folder chain of each entry.
  const parentOf = new Map<string, string>();
  const nested = /GlobalSection\(NestedProjects\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(content);
  if (nested) {
    const re = /^\s*(\{[^}]*\})\s*=\s*(\{[^}]*\})/gm;
    for (let m = re.exec(nested[1]); m; m = re.exec(nested[1])) {
      parentOf.set(m[1].toUpperCase(), m[2].toUpperCase());
    }
  }
  const foldersOf = (guid: string): string[] => {
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let parent = parentOf.get(guid); parent && !seen.has(parent); parent = parentOf.get(parent)) {
      seen.add(parent); // a malformed cycle must not loop forever
      chain.unshift(byGuid.get(parent)?.name ?? '');
    }
    return chain.filter((name) => name !== '');
  };

  // ProjectConfigurationPlatforms: `{guid}.<cfg>|<plat>.ActiveCfg = <cfg>|<plat>` (+ Build.0).
  const tables = new Map<string, Record<string, { project: string; build: boolean }>>();
  const cfgSection = /GlobalSection\(ProjectConfigurationPlatforms\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(content);
  if (cfgSection) {
    const re = /^\s*(\{[^}]*\})\.(.+?)\.(ActiveCfg|Build\.0)\s*=\s*(.+?)\s*$/gm;
    for (let m = re.exec(cfgSection[1]); m; m = re.exec(cfgSection[1])) {
      const guid = m[1].toUpperCase();
      const table = tables.get(guid) ?? {};
      tables.set(guid, table);
      const entry = table[m[2]] ?? { project: '', build: false };
      if (m[3] === 'ActiveCfg') {
        entry.project = m[4];
      } else {
        entry.build = true;
      }
      table[m[2]] = entry;
    }
  }

  const configurations: string[] = [];
  const platforms: string[] = [];
  const solutionSection = /GlobalSection\(SolutionConfigurationPlatforms\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(content);
  if (solutionSection) {
    const re = /^\s*([^=|\n]+)\|([^=\n]+?)\s*=/gm;
    for (let m = re.exec(solutionSection[1]); m; m = re.exec(solutionSection[1])) {
      pushUnique(configurations, m[1].trim());
      pushUnique(platforms, m[2].trim());
    }
  }

  const members: SolutionMember[] = entries
    .filter((e) => e.type !== SOLUTION_FOLDER_TYPE)
    .map((e) => ({
      path: normalizePath(e.path),
      target: msbuildTargetName(foldersOf(e.guid), e.name),
      mapping: { kind: 'table', entries: tables.get(e.guid) ?? {} },
    }));
  return { kind: 'sln', configurations, platforms, members };
}

function parseRule(tag: string): SlnxRule | undefined {
  const value = attr(tag, 'Project');
  if (value === undefined) {
    return undefined;
  }
  // A rule without `Solution` applies to every solution configuration (measured).
  const solution = attr(tag, 'Solution') ?? '*|*';
  const [configuration = '*', platform = '*'] = solution.split('|').map((s) => s.trim());
  return { configuration, platform, value };
}

function parseSlnx(content: string): SolutionModel {
  const configurations: string[] = [];
  const platforms: string[] = [];
  const members: SolutionMember[] = [];

  let folders: string[] = [];
  let inConfigurations = false;
  let current: { member: SolutionMember; rules: Extract<MemberMapping, { kind: 'rules' }> } | undefined;

  const tagRe = /<(\/?)(Configurations|Folder|Project|BuildType|Platform|Build)\b([^>]*?)(\/?)>/gi;
  for (let m = tagRe.exec(content); m; m = tagRe.exec(content)) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const tag = m[3];
    const selfClosing = m[4] === '/';

    if (name === 'configurations') {
      inConfigurations = !closing && !selfClosing;
      continue;
    }
    if (name === 'folder') {
      if (closing) {
        folders = [];
      } else {
        // Folders are flat elements carrying their full path: `/Libs/Inner/`.
        folders = (attr(tag, 'Name') ?? '').split('/').filter((s) => s.length > 0);
        if (selfClosing) {
          folders = [];
        }
      }
      continue;
    }
    if (name === 'project') {
      if (closing) {
        current = undefined;
        continue;
      }
      const path = attr(tag, 'Path');
      if (path === undefined) {
        continue;
      }
      // The project name is the file stem unless a DisplayName is given (measured).
      const stem = (normalizePath(path).split('/').pop() ?? path).replace(/\.[^.]*$/, '');
      const rules: Extract<MemberMapping, { kind: 'rules' }> = { kind: 'rules', buildType: [], platform: [], build: [] };
      const member: SolutionMember = {
        path: normalizePath(path),
        target: msbuildTargetName(folders, attr(tag, 'DisplayName') ?? stem),
        mapping: rules,
      };
      members.push(member);
      current = selfClosing ? undefined : { member, rules };
      continue;
    }
    // BuildType / Platform / Build
    if (closing) {
      continue;
    }
    if (inConfigurations) {
      const declared = attr(tag, 'Name');
      if (declared !== undefined && name === 'buildtype') {
        pushUnique(configurations, declared);
      } else if (declared !== undefined && name === 'platform') {
        pushUnique(platforms, declared);
      }
      continue;
    }
    if (current) {
      const rule = parseRule(tag);
      if (rule) {
        const list = name === 'buildtype' ? current.rules.buildType : name === 'platform' ? current.rules.platform : current.rules.build;
        list.push(rule);
      }
    }
  }

  // Undeclared lists take MSBuild's defaults (measured: a bare .slnx has Debug|Any CPU and
  // Release|Any CPU).
  return {
    kind: 'slnx',
    configurations: configurations.length > 0 ? configurations : ['Debug', 'Release'],
    platforms: platforms.length > 0 ? platforms : ['Any CPU'],
    members,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Lookup + configuration mapping
// ─────────────────────────────────────────────────────────────────────────────

/** The member whose solution-relative path matches `projectPath` (also solution-relative;
 *  case-insensitive, as Windows paths are). */
export function findMember(model: SolutionModel, projectPath: string): SolutionMember | undefined {
  const wanted = normalizePath(projectPath).toLowerCase();
  return model.members.find((m) => m.path.toLowerCase() === wanted);
}

/** `.vcxproj` defaults when a `.slnx` declares no rule (measured: x86 → Win32,
 *  Any CPU → x64, anything else keeps its name; the build type keeps its name). */
function defaultVcxprojPlatform(solutionPlatform: string): string {
  if (solutionPlatform === 'x86') {
    return 'Win32';
  }
  if (solutionPlatform.toLowerCase() === 'any cpu') {
    return 'x64';
  }
  return solutionPlatform;
}

/**
 * The best `.slnx` rule for a solution configuration. Measured: order in the file does not
 * matter — the more specific rule wins, and on a tie a rule naming the configuration beats
 * one naming only the platform (`Debug|*` over `*|x86`).
 */
function matchRule(rules: readonly SlnxRule[], configuration: string, platform: string): SlnxRule | undefined {
  let best: SlnxRule | undefined;
  let bestScore = -1;
  for (const rule of rules) {
    const cfgOk = rule.configuration === '*' || rule.configuration === configuration;
    const platOk = rule.platform === '*' || rule.platform === platform;
    if (!cfgOk || !platOk) {
      continue;
    }
    const score = (rule.configuration === '*' ? 0 : 2) + (rule.platform === '*' ? 0 : 1);
    if (score > bestScore) {
      best = rule;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The project configuration a solution configuration builds `member` with. undefined when a
 * `.sln` lists no ActiveCfg for that solution configuration (the project is not part of it).
 */
export function memberConfig(
  member: SolutionMember,
  configuration: string,
  platform: string,
): ProjectConfigChoice | undefined {
  if (member.mapping.kind === 'table') {
    const entry = member.mapping.entries[`${configuration}|${platform}`];
    if (!entry || !entry.project) {
      return undefined;
    }
    const idx = entry.project.lastIndexOf('|');
    return idx === -1
      ? { configuration: entry.project, platform, build: entry.build }
      : { configuration: entry.project.slice(0, idx), platform: entry.project.slice(idx + 1), build: entry.build };
  }
  const { buildType, platform: platformRules, build } = member.mapping;
  return {
    configuration: matchRule(buildType, configuration, platform)?.value ?? configuration,
    platform: matchRule(platformRules, configuration, platform)?.value ?? defaultVcxprojPlatform(platform),
    build: (matchRule(build, configuration, platform)?.value ?? 'true').toLowerCase() !== 'false',
  };
}

/**
 * Former chip values that still name one solution item (ADR-026 · TASK-076): a member's
 * chips used to list the project's own names (`Win32`); they now list the solution's
 * (`x86`). A project name that only ever comes from one solution name is an alias of it,
 * so a stored `Win32` moves to `x86` instead of being dropped. Names that are already
 * solution names, or that several solution names map to, get no alias.
 */
export function memberAliases(
  model: SolutionModel,
  member: SolutionMember,
): { configurations: Record<string, string[]>; platforms: Record<string, string[]> } {
  const cfgSources = new Map<string, Set<string>>(); // project cfg → solution cfgs mapping to it
  const platSources = new Map<string, Set<string>>();
  const note = (sources: Map<string, Set<string>>, projectName: string, solutionName: string): void => {
    const from = sources.get(projectName) ?? new Set<string>();
    from.add(solutionName);
    sources.set(projectName, from);
  };
  for (const configuration of model.configurations) {
    for (const platform of model.platforms) {
      const choice = memberConfig(member, configuration, platform);
      if (choice) {
        note(cfgSources, choice.configuration, configuration);
        note(platSources, choice.platform, platform);
      }
    }
  }
  const invert = (sources: Map<string, Set<string>>, solutionNames: readonly string[]): Record<string, string[]> => {
    const aliases: Record<string, string[]> = {};
    for (const [projectName, from] of sources) {
      if (from.size !== 1 || solutionNames.includes(projectName)) {
        continue;
      }
      const [solutionName] = [...from];
      if (solutionName !== projectName) {
        (aliases[solutionName] ??= []).push(projectName);
      }
    }
    return aliases;
  };
  return {
    configurations: invert(cfgSources, model.configurations),
    platforms: invert(platSources, model.platforms),
  };
}
