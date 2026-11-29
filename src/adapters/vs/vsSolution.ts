/**
 * Solution model for the Visual Studio adapter (ADR-026) — pure, `vscode`-free.
 *
 * A member `.vcxproj` is built through its solution (`MSBuild <sln> /t:<target>`), the way
 * Visual Studio builds one project. That needs answers this module reads from the
 * `.sln` / `.slnx` text, each matching what MSBuild itself does (measured on MSBuild 18,
 * 2026-11-27/28, from the generated `.metaproj`):
 *   1. the member's target names in the solution metaproj (solutionTarget),
 *   2. which project configuration/platform a solution configuration builds it with, and
 *      whether that configuration builds it at all (memberConfig),
 *   3. the solution's own configurations and platforms (the member's chip lists) and the
 *      combinations that actually exist (configurationPairs),
 *   4. the `CurrentSolutionConfigurationContents` a solution build hands every project
 *      (solutionConfigurationContents) — for the one call that cannot go through the
 *      solution, the TargetPath evaluation.
 *
 * Parsing is regex-based like the rest of the bridge (ADR-009, Node built-ins only). The
 * workspace classification (vsBridge.classifyVsManifests) reads its project list from this
 * same parser, so what is classified as a member is always found again here (R26-07).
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
  /** Solution-relative path, '/'-separated, `.` and inner `..` resolved (leading `..` kept). */
  path: string;
  /** Unique name in the solution metaproj: `Folder\Sub\Name`, cleansed, `Solution:`-prefixed
   *  for the four reserved names (ADR-026). The build target; `<target>:Clean` cleans. */
  target: string;
  /** The project GUID as the solution writes it (`.sln`, `.slnx` `Id`); undefined when the
   *  `.slnx` gives none (MSBuild then makes one up internally). */
  guid?: string;
  /** Solution-level build dependencies, as member paths (normalized like `path`). */
  dependencies: string[];
  mapping: MemberMapping;
}

export interface SolutionModel {
  kind: SolutionKind;
  configurations: string[];
  platforms: string[];
  /** The solution configurations that exist, as `cfg|plat` (a `.sln` lists them; a `.slnx`
   *  builds every configuration × platform). */
  pairs: string[];
  members: SolutionMember[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Target names — MSBuild's own rule (measured, ADR-026)
// ─────────────────────────────────────────────────────────────────────────────

/** Characters MSBuild replaces with `_` in a solution target name. Measured: everything
 *  else (space , + # ! [ ] { } ~ &) is kept as is. */
const CLEANSED = /[%$@;.()']/g;

/** Project names that would shadow the solution's own Build/Clean/Rebuild/Publish target.
 *  MSBuild prefixes the whole unique name with `Solution:` (any case, measured R26-01:
 *  a project `clean` builds via `Solution:clean`, cleans via `Solution:clean:Clean`). */
const DISAMBIGUATED = ['build', 'clean', 'rebuild', 'publish'];

/** The metaproj's own targets (MSBuild 18.12 + its NuGet restore targets, the full list
 *  measured from an emitted metaproj, R26-01). A project whose unique name equals one of
 *  these gets no build target of its own — the metaproj's wins, so `/t:Restore` would
 *  restore instead of building the project `Restore`. Its `:Clean` target is still the
 *  project's. Only these exact names: any other `_`-prefixed name is an ordinary project
 *  target (R28-03, measured: `/t:_ReviewApp` builds it and its dependencies). A newer NuGet
 *  may add a private target this list lacks; such a project builds the restore target's
 *  way instead of its own — the cost of naming a project after an internal target. */
const METAPROJ_TARGETS = new Set(
  [
    'CollectCentralPackageVersions',
    'CollectFrameworkReferences',
    'CollectNuGetAuditSuppressions',
    'CollectPackageDownloads',
    'CollectPackageReferences',
    'CollectPrunePackageReferences',
    'EnableIntermediateOutputPathMismatchWarning',
    'GenerateRestoreGraphFile',
    'GetSolutionConfigurationContents',
    'Restore',
    'ValidateProjects',
    'ValidateSolutionConfiguration',
    'ValidateToolsVersions',
    '_CollectRestoreInputs',
    '_FilterRestoreGraphProjectInputItems',
    '_GenerateDotnetCliToolReferenceSpecs',
    '_GenerateProjectRestoreGraph',
    '_GenerateProjectRestoreGraphAllFrameworks',
    '_GenerateProjectRestoreGraphCurrentProject',
    '_GenerateProjectRestoreGraphPerFramework',
    '_GenerateRestoreDependencies',
    '_GenerateRestoreGraph',
    '_GenerateRestoreGraphProjectEntry',
    '_GenerateRestoreProjectPathItems',
    '_GenerateRestoreProjectPathItemsAllFrameworks',
    '_GenerateRestoreProjectPathItemsCurrentProject',
    '_GenerateRestoreProjectPathItemsPerFramework',
    '_GenerateRestoreProjectPathWalk',
    '_GenerateRestoreProjectSpec',
    '_GenerateRestoreSpecs',
    '_GetAllRestoreProjectPathItems',
    '_GetRestoreFallbackFoldersOverride',
    '_GetRestorePackagesPathOverride',
    '_GetRestoreProjectStyle',
    '_GetRestoreRepositoryPathOverride',
    '_GetRestoreSettings',
    '_GetRestoreSettingsAllFrameworks',
    '_GetRestoreSettingsCurrentProject',
    '_GetRestoreSettingsOverrides',
    '_GetRestoreSettingsPerFramework',
    '_GetRestoreSourcesOverride',
    '_GetRestoreTargetFrameworkOverride',
    '_GetRestoreTargetFrameworksAsItems',
    '_GetRestoreTargetFrameworksOutput',
    '_GetTargetFrameworkOverrides',
    '_IsProjectRestoreSupported',
    '_LoadRestoreGraphEntryPoints',
  ].map((name) => name.toLowerCase()),
);

/** One name segment (project or solution folder) as MSBuild writes it in a target name. */
export function cleanseName(name: string): string {
  return name.replace(CLEANSED, '_');
}

/** `Folder\Sub\Project` with every segment cleansed — the metaproj target that builds the
 *  project; `<target>:Clean` cleans it. The four reserved names get `Solution:` in front. */
export function msbuildTargetName(folders: readonly string[], name: string): string {
  const unique = [...folders, name].map(cleanseName).join('\\');
  return DISAMBIGUATED.includes(unique.toLowerCase()) ? `Solution:${unique}` : unique;
}

/**
 * The `/t:` value that builds (or cleans) just this member through its solution, or
 * undefined when MSBuild offers none: a `,` survives cleansing but splits `/t:` (`;` is
 * already cleansed), and a name equal to one of the metaproj's own targets is shadowed by
 * it (build only). The caller then calls the project directly in its solution context.
 */
export function solutionTarget(member: SolutionMember, action: 'build' | 'clean'): string | undefined {
  if (member.target.includes(',')) {
    return undefined;
  }
  if (action === 'clean') {
    return `${member.target}:Clean`;
  }
  return METAPROJ_TARGETS.has(member.target.toLowerCase()) ? undefined : member.target;
}

// ─────────────────────────────────────────────────────────────────────────────
// Parsing
// ─────────────────────────────────────────────────────────────────────────────

const SOLUTION_FOLDER_TYPE = '{2150E333-8FDC-42A3-9474-1A3956D46DE8}';

/**
 * A solution-relative path normalized for comparison: '/' separators, `.` segments and
 * inner `..` resolved. A leading `..` is kept — a member may live beside the solution's
 * folder (`../app/app.vcxproj`), which is a different project from `app/app.vcxproj`.
 */
export function normalizeMemberPath(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) {
    list.push(value);
  }
}

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** Decode the predefined XML entities and character references (attribute values) in one
 *  pass, as an XML reader does: `&#38;amp;` is the text `&amp;`, not `&` (R30-07 — chained
 *  replacements decoded the `&` a reference produced a second time). */
function xmlDecode(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g, (whole, ref: string) => {
    if (ref.startsWith('#')) {
      const code = ref.startsWith('#x') ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      // A reference to no XML character (past U+10FFFF, NUL, a surrogate, U+FFFE/FFFF) is
      // left as written, like `&#xZZ;`: String.fromCodePoint threw RangeError on the first,
      // and the scan lost every VS project for one bad file (R32-04).
      return isXmlChar(code) ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITIES[ref] ?? whole;
  });
}

/** XML 1.0's `Char` production — the characters a character reference may name. */
function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

/**
 * An attribute value, double- or single-quoted (both are XML, R26-03). The attribute list is
 * read pair by pair from the start, so text inside another attribute's value — a
 * `DisplayName="My Path='ghost.vcxproj'"` — is never taken for an attribute (R28-04).
 * Names compare ignoring case, as before.
 */
function attr(tag: string, name: string): string | undefined {
  const pair = /\s*([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  const wanted = name.toLowerCase();
  let found: string | undefined;
  for (let m = pair.exec(tag); m; m = pair.exec(tag)) {
    if (found === undefined && m[1].toLowerCase() === wanted) {
      found = xmlDecode(m[2] ?? m[3]);
    }
  }
  return found;
}

/** Remove what an XML reader skips — comments, CDATA, processing instructions — so a
 *  commented-out `<Folder>` or `<Project>` is not read as one (R26-03). */
function stripXmlNoise(content: string): string {
  return content
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '');
}

/** Parse a `.sln` or `.slnx` into the model ADR-026 needs. Oddly-shaped files degrade to
 *  fewer members (a member not found here keeps the direct project build). */
export function parseSolution(content: string, kind: SolutionKind): SolutionModel {
  // Never throws: one solution DevSwitcher cannot read must not take the scan down with it
  // — the registry drops an adapter's whole result on an exception, which emptied every VS
  // project for one bad `.slnx` (R32-04). An unreadable solution reads as one with no
  // members: its projects then stand alone, as for a solution file we cannot parse at all.
  try {
    return kind === 'sln' ? parseSln(content) : parseSlnx(content);
  } catch {
    return { kind, configurations: [], platforms: [], pairs: [], members: [] };
  }
}

function parseSln(content: string): SolutionModel {
  interface Entry {
    type: string;
    name: string;
    path: string;
    guid: string;
    dependencies: string[]; // GUIDs, upper-cased
  }
  // Line by line: a `Project(...)` line opens an entry, its ProjectDependencies section
  // lists `{guid} = {guid}` lines, `EndProject` closes it (a missing one is tolerated).
  const entries: Entry[] = [];
  const projectRe = /^Project\("(\{[^}]*\})"\)\s*=\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"(\{[^}]*\})"/;
  let open: Entry | undefined;
  let inDependencies = false;
  for (const line of content.split(/\r?\n/)) {
    const project = projectRe.exec(line);
    if (project) {
      open = { type: project[1].toUpperCase(), name: project[2], path: project[3], guid: project[4], dependencies: [] };
      entries.push(open);
      inDependencies = false;
      continue;
    }
    const trimmed = line.trim();
    if (/^EndProject$/.test(trimmed)) {
      open = undefined;
      inDependencies = false;
    } else if (/^ProjectSection\(ProjectDependencies\)/.test(trimmed)) {
      inDependencies = open !== undefined;
    } else if (/^EndProjectSection$/.test(trimmed)) {
      inDependencies = false;
    } else if (inDependencies && open) {
      const dep = /^(\{[^}]*\})\s*=/.exec(trimmed);
      if (dep) {
        open.dependencies.push(dep[1].toUpperCase());
      }
    }
  }
  const byGuid = new Map(entries.map((e) => [e.guid.toUpperCase(), e]));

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
  // Keys are lower-cased: MSBuild matches solution configuration names ignoring case.
  const tables = new Map<string, Record<string, { project: string; build: boolean }>>();
  const cfgSection = /GlobalSection\(ProjectConfigurationPlatforms\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(content);
  if (cfgSection) {
    const re = /^\s*(\{[^}]*\})\.(.+?)\.(ActiveCfg|Build\.0)\s*=\s*(.+?)\s*$/gm;
    for (let m = re.exec(cfgSection[1]); m; m = re.exec(cfgSection[1])) {
      const guid = m[1].toUpperCase();
      const table = tables.get(guid) ?? {};
      tables.set(guid, table);
      const key = m[2].toLowerCase();
      const entry = table[key] ?? { project: '', build: false };
      if (m[3] === 'ActiveCfg') {
        entry.project = m[4];
      } else {
        entry.build = true;
      }
      table[key] = entry;
    }
  }

  const configurations: string[] = [];
  const platforms: string[] = [];
  const pairs: string[] = [];
  const solutionSection = /GlobalSection\(SolutionConfigurationPlatforms\)[^\n]*\n([\s\S]*?)EndGlobalSection/.exec(content);
  if (solutionSection) {
    const re = /^\s*([^=|\n]+)\|([^=\n]+?)\s*=/gm;
    for (let m = re.exec(solutionSection[1]); m; m = re.exec(solutionSection[1])) {
      pushUnique(configurations, m[1].trim());
      pushUnique(platforms, m[2].trim());
      pushUnique(pairs, `${m[1].trim()}|${m[2].trim()}`);
    }
  }

  const projects = entries.filter((e) => e.type !== SOLUTION_FOLDER_TYPE);
  const pathOfGuid = new Map(projects.map((e) => [e.guid.toUpperCase(), normalizeMemberPath(e.path)]));
  const members: SolutionMember[] = projects.map((e) => ({
    path: normalizeMemberPath(e.path),
    target: msbuildTargetName(foldersOf(e.guid.toUpperCase()), e.name),
    guid: e.guid,
    dependencies: e.dependencies.map((g) => pathOfGuid.get(g)).filter((p): p is string => p !== undefined),
    mapping: { kind: 'table', entries: tables.get(e.guid.toUpperCase()) ?? {} },
  }));
  return { kind: 'sln', configurations, platforms, pairs, members };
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

function parseSlnx(raw: string): SolutionModel {
  const content = stripXmlNoise(raw);
  const configurations: string[] = [];
  const platforms: string[] = [];
  const members: SolutionMember[] = [];

  let folders: string[] = [];
  let inConfigurations = false;
  let current: { member: SolutionMember; rules: Extract<MemberMapping, { kind: 'rules' }> } | undefined;

  // `(?=[\s/>])` ends the element name, so `<ProjectFoo>` is not a `<Project>`.
  const tagRe = /<(\/?)(Configurations|Folder|Project|BuildType|Platform|Build|BuildDependency)(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/gi;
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
      const normalized = normalizeMemberPath(path);
      const stem = (normalized.split('/').pop() ?? normalized).replace(/\.[^.]*$/, '');
      const rules: Extract<MemberMapping, { kind: 'rules' }> = { kind: 'rules', buildType: [], platform: [], build: [] };
      const member: SolutionMember = {
        path: normalized,
        target: msbuildTargetName(folders, attr(tag, 'DisplayName') ?? stem),
        guid: attr(tag, 'Id'),
        dependencies: [],
        mapping: rules,
      };
      members.push(member);
      current = selfClosing ? undefined : { member, rules };
      continue;
    }
    if (closing) {
      continue;
    }
    if (name === 'builddependency') {
      const dependency = attr(tag, 'Project');
      if (current && dependency !== undefined) {
        current.member.dependencies.push(normalizeMemberPath(dependency));
      }
      continue;
    }
    // BuildType / Platform / Build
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
  // Release|Any CPU). Every configuration × platform is a solution configuration.
  const cfgs = configurations.length > 0 ? configurations : ['Debug', 'Release'];
  const plats = platforms.length > 0 ? platforms : ['Any CPU'];
  return {
    kind: 'slnx',
    configurations: cfgs,
    platforms: plats,
    pairs: cfgs.flatMap((c) => plats.map((p) => `${c}|${p}`)),
    members,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Lookup + configuration mapping
// ─────────────────────────────────────────────────────────────────────────────

/** The member whose solution-relative path matches `projectPath` (also solution-relative;
 *  `.`/`..` resolved and case-insensitive, as Windows paths are — R26-07). */
export function findMember(model: SolutionModel, projectPath: string): SolutionMember | undefined {
  const wanted = normalizeMemberPath(projectPath).toLowerCase();
  return model.members.find((m) => m.path.toLowerCase() === wanted);
}

/** The solution configuration `cfg|plat` as the solution spells it, matched ignoring case
 *  (MSBuild does); undefined when the solution has no such combination (R26-05). */
export function findPair(model: SolutionModel, configuration: string, platform: string): string | undefined {
  const wanted = `${configuration}|${platform}`.toLowerCase();
  return model.pairs.find((pair) => pair.toLowerCase() === wanted);
}

/**
 * The default chip values for a solution (root or member): Debug and x64 when that
 * combination exists, otherwise an existing one — never two defaults that are each
 * listed but do not exist together (R26-05: `Debug|x86` + `Release|x64` must not seed
 * `Debug|x64`). `chosen` holds what is already stored: the missing value is picked among
 * the pairs that go with it — a stored platform constrains the configuration as much as a
 * stored configuration constrains the platform (R28-08).
 */
export function defaultPair(
  model: Pick<SolutionModel, 'configurations' | 'platforms' | 'pairs'>,
  chosen: { configuration?: string; platform?: string } = {},
): { configuration?: string; platform?: string } {
  const same = (a: string, b: string | undefined): boolean => b !== undefined && a.toLowerCase() === b.toLowerCase();
  const pairs = model.pairs.map((pair): [string, string] => {
    const idx = pair.indexOf('|');
    return [pair.slice(0, idx), pair.slice(idx + 1)];
  });
  const prefer = (names: string[], preferred: string): string | undefined =>
    names.includes(preferred) ? preferred : names[0];

  // Configuration: among the pairs with the stored platform, when one is stored.
  const forPlatform = pairs.filter(([, p]) => chosen.platform === undefined || same(p, chosen.platform)).map(([c]) => c);
  const cfg =
    chosen.configuration ??
    prefer(forPlatform.length > 0 ? forPlatform : pairs.map(([c]) => c), 'Debug') ??
    model.configurations[0];
  // Platform: among the pairs with that configuration.
  const forCfg = pairs.filter(([c]) => same(c, cfg)).map(([, p]) => p);
  const platform = chosen.platform ?? prefer(forCfg.length > 0 ? forCfg : model.platforms, 'x64');
  return { configuration: cfg, platform };
}

/** `.vcxproj` defaults when a `.slnx` declares no rule (measured: x86 → Win32,
 *  Any CPU → x64, anything else keeps its name; the build type keeps its name). */
function defaultVcxprojPlatform(solutionPlatform: string): string {
  if (solutionPlatform.toLowerCase() === 'x86') {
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
 * one naming only the platform (`Debug|*` over `*|x86`). Names compare ignoring case
 * (R26-08: `dEbUg|x64` applies to `Debug|x64`, measured).
 */
function matchRule(rules: readonly SlnxRule[], configuration: string, platform: string): SlnxRule | undefined {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  let best: SlnxRule | undefined;
  let bestScore = -1;
  for (const rule of rules) {
    const cfgOk = rule.configuration === '*' || same(rule.configuration, configuration);
    const platOk = rule.platform === '*' || same(rule.platform, platform);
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
    const entry = member.mapping.entries[`${configuration}|${platform}`.toLowerCase()];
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

// ─────────────────────────────────────────────────────────────────────────────
// CurrentSolutionConfigurationContents (R26-02)
// ─────────────────────────────────────────────────────────────────────────────

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The `CurrentSolutionConfigurationContents` a solution build passes every project for one
 * solution configuration, in MSBuild's own shape (SolutionProjectGenerator, measured on
 * MSBuild 18): one `<ProjectConfiguration>` per project the configuration includes, with
 * its GUID, absolute path, whether it builds, the project configuration, and the
 * dependencies that build too. Projects read it to map their ProjectReferences
 * (AssignProjectConfiguration), and some condition properties on it.
 *
 * Not byte-identical for a `.slnx` without `Id`s: MSBuild makes up GUIDs there. Stand-ins
 * from the member index keep the document self-consistent; a reader matching a reference
 * finds it by AbsolutePath either way, since the made-up GUIDs match nothing in the
 * projects either.
 */
export function solutionConfigurationContents(
  model: SolutionModel,
  configuration: string,
  platform: string,
  absolutePath: (memberPath: string) => string,
): string {
  const guidOf = new Map<string, string>();
  model.members.forEach((member, index) => {
    guidOf.set(member.path.toLowerCase(), member.guid ?? `{00000000-0000-0000-0000-${(index + 1).toString(16).toUpperCase().padStart(12, '0')}}`);
  });
  const choices = new Map(model.members.map((m) => [m.path.toLowerCase(), memberConfig(m, configuration, platform)]));
  const lines: string[] = [];
  for (const member of model.members) {
    const choice = choices.get(member.path.toLowerCase());
    if (!choice) {
      continue;
    }
    const deps = member.dependencies
      .filter((dep) => choices.get(dep.toLowerCase())?.build === true)
      .map((dep) => `<ProjectDependency Project="${xmlEscape(guidOf.get(dep.toLowerCase()) ?? '')}" />`)
      .join('');
    lines.push(
      `  <ProjectConfiguration Project="${xmlEscape(guidOf.get(member.path.toLowerCase())!)}" ` +
        `AbsolutePath="${xmlEscape(absolutePath(member.path))}" BuildProjectInSolution="${choice.build ? 'True' : 'False'}">` +
        `${xmlEscape(`${choice.configuration}|${choice.platform}`)}${deps}</ProjectConfiguration>`,
    );
  }
  return lines.length === 0 ? '<SolutionConfiguration />' : ['<SolutionConfiguration>', ...lines, '</SolutionConfiguration>'].join('\r\n');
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
