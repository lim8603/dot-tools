import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { vsAdapter } from '../../adapters/vs/vsAdapter';
import { defaultVswherePath } from '../../adapters/vs/vsBridge';
import type { InvocationConfig, ProjectInfo, Selection } from '../../core/types';

const VC = '{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}';
const APP = '{C5000000-0000-0000-0000-000000000001}';
const CLEAN = '{C5000000-0000-0000-0000-000000000002}';
const LIB = '{C5000000-0000-0000-0000-000000000003}';

/** Solution configurations: Debug|x64 → Debug|x64; Release|x64 → Retail|x64. The member
 *  named `Clean` (R26-01) is unchecked in Release|x64 (R26-09). */
function sln(cleanName: string): string {
  return [
    '',
    'Microsoft Visual Studio Solution File, Format Version 12.00',
    `Project("${VC}") = "app", "app\\app.vcxproj", "${APP}"`,
    'EndProject',
    `Project("${VC}") = "${cleanName}", "Clean\\Clean.vcxproj", "${CLEAN}"`,
    'EndProject',
    `Project("${VC}") = "lib", "lib\\lib.vcxproj", "${LIB}"`,
    'EndProject',
    'Global',
    '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
    '\t\tDebug|x64 = Debug|x64',
    '\t\tRelease|x64 = Release|x64',
    '\tEndGlobalSection',
    '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
    ...[APP, CLEAN, LIB].flatMap((guid) => [
      `\t\t${guid}.Debug|x64.ActiveCfg = Debug|x64`,
      `\t\t${guid}.Debug|x64.Build.0 = Debug|x64`,
      `\t\t${guid}.Release|x64.ActiveCfg = Retail|x64`,
      ...(guid === CLEAN ? [] : [`\t\t${guid}.Release|x64.Build.0 = Retail|x64`]),
    ]),
    '\tEndGlobalSection',
    'EndGlobal',
    '',
  ].join('\r\n');
}

// The same app in an XML solution, written the ways the review found misread (R26-03 a
// commented-out folder and single quotes, R26-07 `./`, R26-08 a rule in another case).
const SLNX = `<Solution>
  <Configurations>
    <BuildType Name="Debug" />
    <BuildType Name="Release" />
    <Platform Name="x64" />
  </Configurations>
  <!-- <Folder Name="/Ghost/"> -->
  <Project Path='./app/app.vcxproj'>
    <BuildType Solution='rElEaSe|*' Project='Retail' />
    <BuildDependency Project="./lib/lib.vcxproj" />
  </Project>
  <Project Path="./lib/lib.vcxproj">
    <BuildType Solution="Release|*" Project="Retail" />
  </Project>
</Solution>
`;

function vcxproj(guid: string, type: string, extra: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemGroup Label="ProjectConfigurations">
    <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
    <ProjectConfiguration Include="Retail|x64"><Configuration>Retail</Configuration><Platform>x64</Platform></ProjectConfiguration>
  </ItemGroup>
  <PropertyGroup Label="Globals"><ProjectGuid>${guid}</ProjectGuid></PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
  <PropertyGroup Label="Configuration"><ConfigurationType>${type}</ConfigurationType><PlatformToolset>$(DefaultPlatformToolset)</PlatformToolset></PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props" />
${extra}
  <ItemGroup><ClCompile Include="main.cpp" /></ItemGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets" />
</Project>
`;
}

// R26-02: an output directory that only a solution build picks — it reads both properties
// the metaproj hands a project besides the macros. A direct call without them lands in
// direct\, so Build (through the solution) and Run/Clean (direct) would disagree.
const APP_EXTRA = `  <PropertyGroup>
    <OutDir>$(SolutionDir)direct\\$(Configuration)\\</OutDir>
    <OutDir Condition="'$(BuildingSolutionFile)' == 'true' and '$(CurrentSolutionConfigurationContents.Contains(\`app.vcxproj\`))' == 'True'">$(SolutionDir)solution\\$(Configuration)\\</OutDir>
  </PropertyGroup>
  <ItemGroup><ProjectReference Include="..\\lib\\lib.vcxproj"><Project>${LIB}</Project></ProjectReference></ItemGroup>`;

/** MSBuild via vswhere, the way VsBridge finds it; undefined when VS / C++ tools are absent. */
function findMsbuild(): string | undefined {
  try {
    const out = execFileSync(
      defaultVswherePath(),
      ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-find', 'MSBuild\\**\\Bin\\MSBuild.exe'],
      { encoding: 'utf8' },
    );
    const path = out.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return path && existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Run a task's own ProcessExecution (VS Code's spawn + quoting) and resolve its exit code. */
async function runToEnd(source: vscode.Task): Promise<number | undefined> {
  const task = new vscode.Task(source.definition, vscode.TaskScope.Workspace, source.name, source.source, source.execution);
  const execution = await vscode.tasks.executeTask(task);
  return new Promise((resolve) => {
    const sub = vscode.tasks.onDidEndTaskProcess((e) => {
      if (e.execution === execution) {
        sub.dispose();
        resolve(e.exitCode);
      }
    });
  });
}

function argsOf(task: vscode.Task): string[] {
  return (task.execution as vscode.ProcessExecution).args;
}

/**
 * Session #026 review findings R26-01…R26-10 against real MSBuild, through VS Code's own
 * task spawn (the escaped solution configuration XML has to survive it), in a folder whose
 * name has a space.
 */
describe('VS solution members — review regressions (session #026)', function () {
  this.timeout(600000);
  let dir: string;
  let app: ProjectInfo;
  let clean: ProjectInfo;
  let slnxApp: ProjectInfo;
  const none: InvocationConfig = {};
  const sel = (profile: string, project: ProjectInfo): Selection => ({ projectId: project.id, values: { profile, architecture: 'x64' } });
  const out = (...parts: string[]): string => join(dir, ...parts);

  before(function () {
    if (process.platform !== 'win32' || !findMsbuild()) {
      this.skip();
    }
    // The long form of the path: MSBuild reports paths long, and a temp folder can be an 8.3
    // short one (`C:\Users\RUNNER~1\...` on a CI runner) — the same file under another name.
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds vs review-')));
    for (const sub of ['app', 'Clean', 'lib', 'x']) {
      mkdirSync(join(dir, sub));
    }
    writeFileSync(join(dir, 'rev.sln'), sln('Clean'));
    writeFileSync(join(dir, 'rev.slnx'), SLNX);
    writeFileSync(join(dir, 'app', 'app.vcxproj'), vcxproj(APP, 'Application', APP_EXTRA));
    writeFileSync(join(dir, 'app', 'main.cpp'), 'int lib_fn();\nint main() { return lib_fn() - 1; }\n');
    writeFileSync(join(dir, 'Clean', 'Clean.vcxproj'), vcxproj(CLEAN, 'Application', ''));
    writeFileSync(join(dir, 'Clean', 'main.cpp'), 'int main() { return 0; }\n');
    writeFileSync(join(dir, 'lib', 'lib.vcxproj'), vcxproj(LIB, 'StaticLibrary', ''));
    writeFileSync(join(dir, 'lib', 'main.cpp'), 'int lib_fn() { return 1; }\n');

    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(dir), name: 'rev', index: 0 };
    const member = (rel: string, parent: string): ProjectInfo => ({
      id: `vs:${rel}`,
      name: rel.split('/').pop()!.replace(/\.vcxproj$/, ''),
      adapterId: 'vs',
      manifestPath: join(dir, ...rel.split('/')),
      workspaceFolder: folder,
      parentId: `vs:${parent}`,
    });
    app = member('app/app.vcxproj', 'rev.sln');
    clean = member('Clean/Clean.vcxproj', 'rev.sln');
    slnxApp = member('app/app.vcxproj', 'rev.slnx');
  });

  after(() => {
    vsAdapter.invalidateCache?.();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('R26-02: Build, Run/Debug and "this project only" Clean agree on the output path', async () => {
    const s = sel('Debug', app);
    await vsAdapter.prepareInvocation!(app, s, none);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(app, s, none)), 0, 'MSBuild failed — see the task terminal');
    const built = out('solution', 'Debug', 'app.exe');
    assert.ok(existsSync(built), 'the solution build picked the solution-only OutDir');
    vsAdapter.invalidateCache?.(); // a fresh evaluation
    const exe = await vsAdapter.resolveExecutable(app, s, none);
    assert.equal(exe.toLowerCase(), built.toLowerCase(), 'run/debug resolve the file the build wrote');
    assert.ok(existsSync(out('Debug', 'lib.lib')) || existsSync(out('x64', 'Debug', 'lib.lib')), 'lib was built');

    const task = (await vsAdapter.createCleanTask!(app, s, none, 'project'))!;
    assert.equal(await runToEnd(task), 0);
    assert.equal(existsSync(built), false, 'Clean removed what the build wrote');
    assert.ok(
      existsSync(out('Debug', 'lib.lib')) || existsSync(out('x64', 'Debug', 'lib.lib')),
      'the ProjectReference kept its output (this project only)',
    );
  });

  it('R26-04: the user\'s Configuration/Platform pick the solution configuration for run and clean too', async () => {
    const s = sel('Debug', app);
    const config: InvocationConfig = { compiler: { msbuildProperties: ['Configuration=Release', 'Platform=x64'] } };
    await vsAdapter.prepareInvocation!(app, s, config);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(app, s, config)), 0);
    const built = out('solution', 'Retail', 'app.exe'); // Release|x64 → Retail|x64
    assert.ok(existsSync(built), 'the build used the mapped Retail configuration');
    const exe = await vsAdapter.resolveExecutable(app, s, config);
    assert.equal(exe.toLowerCase(), built.toLowerCase());
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(app, s, config, 'project'))!), 0);
    assert.equal(existsSync(built), false, 'Clean removed the Retail output, not a Release one');
  });

  it('R26-01: a member named Clean builds itself and cleans nothing else', async () => {
    const s = sel('Debug', app);
    await vsAdapter.prepareInvocation!(app, s, none);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(app, s, none)), 0);
    const appExe = out('solution', 'Debug', 'app.exe');
    assert.ok(existsSync(appExe));

    const c = sel('Debug', clean);
    await vsAdapter.prepareInvocation!(clean, c, none);
    const task = vsAdapter.createBuildTask(clean, c, none);
    assert.ok(argsOf(task).includes('/t:Solution:Clean'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
    assert.ok(existsSync(out('x64', 'Debug', 'Clean.exe')), 'the member Clean was built');
    assert.ok(existsSync(appExe), 'the other projects were not cleaned');
  });

  it('R26-09: "this project only" Clean stops for a member the configuration does not build', async () => {
    await assert.rejects(
      () => vsAdapter.createCleanTask!(clean, sel('Release', clean), none, 'project'),
      /not built in the solution configuration Release\|x64/,
    );
  });

  it('R26-03/07/08: a .slnx with a comment, single quotes, ./ and a case-different rule builds through it', async () => {
    const s = sel('Release', slnxApp);
    await vsAdapter.prepareInvocation!(slnxApp, s, none);
    const task = vsAdapter.createBuildTask(slnxApp, s, none);
    assert.equal(argsOf(task)[0].toLowerCase(), out('rev.slnx').toLowerCase(), 'built through the .slnx (R26-07)');
    assert.ok(argsOf(task).includes('/t:app'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0, 'MSBuild accepted the target (R26-03)');
    const built = out('solution', 'Retail', 'app.exe');
    assert.ok(existsSync(built), 'MSBuild applied the rElEaSe rule');
    const exe = await vsAdapter.resolveExecutable(slnxApp, s, none);
    assert.equal(exe.toLowerCase(), built.toLowerCase(), 'the path follows the same rule (R26-08)');
  });

  it('R26-10: a build right after saving the solution uses the saved member name', async () => {
    const c = sel('Debug', clean);
    await vsAdapter.prepareInvocation!(clean, c, none); // cache warm with "Clean"
    writeFileSync(join(dir, 'rev.sln'), sln('Renamed')); // saved; no rescan / invalidate yet
    await vsAdapter.prepareInvocation!(clean, c, none);
    const task = vsAdapter.createBuildTask(clean, c, none);
    assert.ok(argsOf(task).includes('/t:Renamed'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
  });
});

/** R26-05 — defaults that exist together (no MSBuild needed: chips read the file). */
describe('VS chip defaults name an existing solution configuration (R26-05)', () => {
  let dir: string;
  before(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds-vs-pairs-'))); // long form, as above
    mkdirSync(join(dir, 'app'));
    writeFileSync(join(dir, 'app', 'app.vcxproj'), '<Project />');
    writeFileSync(
      join(dir, 'p.sln'),
      [
        `Project("${VC}") = "app", "app\\app.vcxproj", "${APP}"`,
        'EndProject',
        'Global',
        '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
        '\t\tDebug|x86 = Debug|x86',
        '\t\tRelease|x64 = Release|x64',
        '\tEndGlobalSection',
        '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
        `\t\t${APP}.Debug|x86.ActiveCfg = Debug|Win32`,
        `\t\t${APP}.Debug|x86.Build.0 = Debug|Win32`,
        `\t\t${APP}.Release|x64.ActiveCfg = Release|x64`,
        `\t\t${APP}.Release|x64.Build.0 = Release|x64`,
        '\tEndGlobalSection',
        'EndGlobal',
      ].join('\r\n'),
    );
  });
  after(() => {
    vsAdapter.invalidateCache?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('seeds Debug|x86, not Debug|x64; Release then defaults to x64', async () => {
    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(dir), name: 'p', index: 0 };
    const root: ProjectInfo = { id: 'vs:p.sln', name: 'p', adapterId: 'vs', manifestPath: join(dir, 'p.sln'), workspaceFolder: folder };
    const member: ProjectInfo = { ...root, id: 'vs:app/app.vcxproj', name: 'app', manifestPath: join(dir, 'app', 'app.vcxproj'), parentId: 'vs:p.sln' };
    for (const project of [root, member]) {
      const [profile, platform] = vsAdapter.chips;
      assert.equal(await profile.defaultValue!(project), 'Debug', project.id);
      const selection = (value: string): Selection => ({ projectId: project.id, values: { profile: value } });
      assert.equal(await platform.defaultValue!(project, { selection: selection('Debug') }), 'x86', project.id);
      assert.equal(await platform.defaultValue!(project, { selection: selection('Release') }), 'x64', project.id);
      // R28-08: a stored platform alone picks a configuration that goes with it.
      const platformOnly = (value: string): Selection => ({ projectId: project.id, values: { architecture: value } });
      assert.equal(await profile.defaultValue!(project, { selection: platformOnly('x64') }), 'Release', project.id);
      assert.equal(await profile.defaultValue!(project, { selection: platformOnly('x86') }), 'Debug', project.id);
    }
  });
});

const TOOL = '{C6000000-0000-0000-0000-000000000001}';
const DEP = '{C6000000-0000-0000-0000-000000000002}';

/** `_ReviewApp` (tool/) depends on lib at solution level; Release|x64 maps to Retail|x64,
 *  Debug|x64 to `debugMapsTo` (a pre-build event remapping it, R30-03). */
function underscoreSln(name: string, debugMapsTo = 'Debug'): string {
  return [
    'Microsoft Visual Studio Solution File, Format Version 12.00',
    `Project("${VC}") = "${name}", "tool\\tool.vcxproj", "${TOOL}"`,
    '\tProjectSection(ProjectDependencies) = postProject',
    `\t\t${DEP} = ${DEP}`,
    '\tEndProjectSection',
    'EndProject',
    `Project("${VC}") = "lib", "lib\\lib.vcxproj", "${DEP}"`,
    'EndProject',
    'Global',
    '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
    '\t\tDebug|x64 = Debug|x64',
    '\t\tRelease|x64 = Release|x64',
    '\tEndGlobalSection',
    '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
    ...[TOOL, DEP].flatMap((guid) => [
      `\t\t${guid}.Debug|x64.ActiveCfg = ${debugMapsTo}|x64`,
      `\t\t${guid}.Debug|x64.Build.0 = ${debugMapsTo}|x64`,
      `\t\t${guid}.Release|x64.ActiveCfg = Retail|x64`,
      `\t\t${guid}.Release|x64.Build.0 = Retail|x64`,
    ]),
    '\tEndGlobalSection',
    'EndGlobal',
    '',
  ].join('\r\n');
}

const HAN = '{C8000000-0000-0000-0000-000000000001}';

/** One project in a Hangul folder (R30-02). */
function hangulSln(): string {
  return [
    'Microsoft Visual Studio Solution File, Format Version 12.00',
    `Project("${VC}") = "h", "한글\\h.vcxproj", "${HAN}"`,
    'EndProject',
    'Global',
    '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
    '\t\tDebug|x64 = Debug|x64',
    '\tEndGlobalSection',
    '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
    `\t\t${HAN}.Debug|x64.ActiveCfg = Debug|x64`,
    `\t\t${HAN}.Debug|x64.Build.0 = Debug|x64`,
    '\tEndGlobalSection',
    'EndGlobal',
    '',
  ].join('\r\n');
}

const ODD = '{C9000000-0000-0000-0000-000000000001}';
/** A member folder named with an NBSP and an ideographic space (R34-05) — both legal in a
 *  Windows path, both an argument boundary to MSBuild outside quotes. */
const ODD_DIR = 'n b　c';

/** One project in the ODD_DIR folder. */
function oddSln(): string {
  return [
    'Microsoft Visual Studio Solution File, Format Version 12.00',
    `Project("${VC}") = "o", "${ODD_DIR}\\o.vcxproj", "${ODD}"`,
    'EndProject',
    'Global',
    '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
    '\t\tDebug|x64 = Debug|x64',
    '\tEndGlobalSection',
    '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
    `\t\t${ODD}.Debug|x64.ActiveCfg = Debug|x64`,
    `\t\t${ODD}.Debug|x64.Build.0 = Debug|x64`,
    '\tEndGlobalSection',
    'EndGlobal',
    '',
  ].join('\r\n');
}

/** The output name a property sheet decides (R34-02: a pre-build event rewriting it). */
const pathProps = (name: string): string => `<Project><PropertyGroup><TargetName>${name}</TargetName></PropertyGroup></Project>\n`;

/** A 200-project solution: app plus ghosts with long paths (only app is ever called). */
function bigSln(): string {
  const ghosts = Array.from({ length: 200 }, (_, i) => ({
    guid: `{C7000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}}`,
    rel: `modules\\${'segment-'.repeat(20)}${i}\\ghost${i}.vcxproj`,
  }));
  return [
    'Microsoft Visual Studio Solution File, Format Version 12.00',
    `Project("${VC}") = "app", "app\\app.vcxproj", "${APP}"`,
    'EndProject',
    ...ghosts.flatMap((g, i) => [`Project("${VC}") = "ghost${i}", "${g.rel}", "${g.guid}"`, 'EndProject']),
    'Global',
    '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
    '\t\tDebug|x64 = Debug|x64',
    '\tEndGlobalSection',
    '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
    ...[APP, ...ghosts.map((g) => g.guid)].flatMap((guid) => [
      `\t\t${guid}.Debug|x64.ActiveCfg = Debug|x64`,
      `\t\t${guid}.Debug|x64.Build.0 = Debug|x64`,
    ]),
    '\tEndGlobalSection',
    'EndGlobal',
    '',
  ].join('\r\n');
}

/**
 * Session #029 follow-up review findings (R28-*) against real MSBuild, through VS Code's
 * task spawn, in a folder whose name has a space and Hangul (the response file is a path).
 */
describe('VS solution members — follow-up review regressions (session #029)', function () {
  this.timeout(600000);
  let dir: string;
  let tool: ProjectInfo;
  let bigApp: ProjectInfo;
  let han: ProjectInfo;
  let odd: ProjectInfo;
  const none: InvocationConfig = {};
  const sel = (profile: string, project: ProjectInfo): Selection => ({ projectId: project.id, values: { profile, architecture: 'x64' } });
  const out = (...parts: string[]): string => join(dir, ...parts);

  before(function () {
    if (process.platform !== 'win32' || !findMsbuild()) {
      this.skip();
    }
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds vs 보완-'))); // long form, as above
    for (const sub of ['app', 'tool', 'lib']) {
      mkdirSync(join(dir, sub));
    }
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    writeFileSync(join(dir, 'big.sln'), bigSln());
    writeFileSync(join(dir, 'tool', 'tool.vcxproj'), vcxproj(TOOL, 'Application', ''));
    writeFileSync(join(dir, 'tool', 'main.cpp'), 'int main() { return 0; }\n');
    writeFileSync(join(dir, 'lib', 'lib.vcxproj'), vcxproj(DEP, 'StaticLibrary', ''));
    writeFileSync(join(dir, 'lib', 'main.cpp'), 'int lib_fn() { return 1; }\n');
    // app: the solution-only OutDir of the R26-02 fixture, no ProjectReference.
    writeFileSync(join(dir, 'app', 'app.vcxproj'), vcxproj(APP, 'Application', APP_EXTRA.split('\n').slice(0, 4).join('\n')));
    writeFileSync(join(dir, 'app', 'main.cpp'), 'int main() { return 0; }\n');

    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(dir), name: 'fu', index: 0 };
    const member = (rel: string, parent: string): ProjectInfo => ({
      id: `vs:${rel}`,
      name: rel.split('/').pop()!.replace(/\.vcxproj$/, ''),
      adapterId: 'vs',
      manifestPath: join(dir, ...rel.split('/')),
      workspaceFolder: folder,
      parentId: `vs:${parent}`,
    });
    tool = member('tool/tool.vcxproj', 'under.sln');
    bigApp = member('app/app.vcxproj', 'big.sln');

    // R30-02: a project in a Hangul folder whose output directory depends on finding its own
    // full path in the solution configuration XML — a mangled XML lands it in fallback\.
    mkdirSync(join(dir, '한글'));
    // With a BOM, as Visual Studio saves it: without one MSBuild itself reads a .sln in the
    // ANSI code page and cannot find the Hangul folder (MSB3202, measured).
    writeFileSync(join(dir, 'hangul.sln'), `﻿${hangulSln()}`);
    writeFileSync(
      join(dir, '한글', 'h.vcxproj'),
      vcxproj(
        HAN,
        'Application',
        `  <PropertyGroup>
    <OutDir>$(SolutionDir)fallback\\</OutDir>
    <OutDir Condition="'$(BuildingSolutionFile)' == 'true' and '$(CurrentSolutionConfigurationContents.ToLowerInvariant().Contains($(MSBuildProjectFullPath.ToLowerInvariant())))' == 'True'">$(SolutionDir)solution\\</OutDir>
  </PropertyGroup>`,
      ),
    );
    writeFileSync(join(dir, '한글', 'main.cpp'), 'int main() { return 0; }\n');
    han = member('한글/h.vcxproj', 'hangul.sln');

    // R34-05 / R34-02: the same solution-context OutDir in a folder with Unicode spaces, and
    // an output name that an imported property sheet decides.
    mkdirSync(join(dir, ODD_DIR));
    writeFileSync(join(dir, 'odd.sln'), `﻿${oddSln()}`);
    writeFileSync(
      join(dir, ODD_DIR, 'o.vcxproj'),
      vcxproj(
        ODD,
        'Application',
        `  <Import Project="path.props" />
  <PropertyGroup>
    <OutDir>$(SolutionDir)fallback\\</OutDir>
    <OutDir Condition="'$(BuildingSolutionFile)' == 'true' and '$(CurrentSolutionConfigurationContents.ToLowerInvariant().Contains($(MSBuildProjectFullPath.ToLowerInvariant())))' == 'True'">$(SolutionDir)solution\\</OutDir>
  </PropertyGroup>`,
      ),
    );
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('before'));
    writeFileSync(join(dir, ODD_DIR, 'main.cpp'), 'int main() { return 0; }\n');
    odd = member(`${ODD_DIR}/o.vcxproj`, 'odd.sln');
  });

  after(() => {
    vsAdapter.invalidateCache?.();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('R28-01: a 200-project solution — path lookup and project Clean run (no over-long command line)', async () => {
    const s = sel('Debug', bigApp);
    vsAdapter.invalidateCache?.();
    const exe = await vsAdapter.resolveExecutable(bigApp, s, none);
    assert.equal(exe.toLowerCase(), out('solution', 'Debug', 'app.exe').toLowerCase(), 'the solution context arrived');
    const task = (await vsAdapter.createCleanTask!(bigApp, s, none, 'project'))!;
    const rsp = argsOf(task).find((a) => a.startsWith('@'));
    assert.ok(rsp && statSync(rsp.slice(1)).size > 40000, `the configuration XML went into a response file: ${rsp}`);
    assert.ok(argsOf(task).join(' ').length < 8000, 'the command line itself stays short');
    assert.equal(await runToEnd(task), 0, 'MSBuild accepted the response file');
  });

  it('R28-03: a _-prefixed member builds through its solution, dependency first', async () => {
    const s = sel('Debug', tool);
    rmSync(out('x64', 'Debug', 'lib.lib'), { force: true });
    await vsAdapter.prepareInvocation!(tool, s, none);
    const task = vsAdapter.createBuildTask(tool, s, none);
    assert.equal(argsOf(task)[0].toLowerCase(), out('under.sln').toLowerCase());
    assert.ok(argsOf(task).includes('/t:_ReviewApp'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
    assert.ok(existsSync(out('x64', 'Debug', 'lib.lib')), 'the solution dependency was built');
  });

  it('R28-02: a property line with , and ; is one property — Build and Run agree', async () => {
    const s = sel('Debug', tool);
    const config: InvocationConfig = { compiler: { msbuildProperties: ['Marker=test,Configuration=Release', 'Other=a;b'] } };
    await vsAdapter.prepareInvocation!(tool, s, config);
    const task = vsAdapter.createBuildTask(tool, s, config);
    assert.ok(argsOf(task).includes('/p:Marker=test%2CConfiguration=Release'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
    const built = out('x64', 'Debug', 'tool.exe');
    assert.ok(existsSync(built), 'the build stayed on Debug');
    assert.equal(existsSync(out('x64', 'Retail', 'tool.exe')), false, 'not Retail');
    const exe = await vsAdapter.resolveExecutable(tool, s, config);
    assert.equal(exe.toLowerCase(), built.toLowerCase());
  });

  it('R28-07: a solution saved between prepare and the build task (a pre-build event) is read again', async () => {
    const s = sel('Debug', tool);
    await vsAdapter.prepareInvocation!(tool, s, none); // sees _ReviewApp
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_Renamed')); // the pre-build event's save
    const task = vsAdapter.createBuildTask(tool, s, none);
    assert.ok(argsOf(task).includes('/t:_Renamed'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
  });

  // ── Session #031 re-review findings (R30-*) ──────────────────────────────────────

  it('R30-01: an imported "@file" line never reaches MSBuild — every action stops on it', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    const config: InvocationConfig = { compiler: { msbuildProperties: ['Ok=1', `@${out('evil.rsp')}`] } };
    await assert.rejects(() => vsAdapter.prepareInvocation!(tool, s, config), /Name=Value/);
    await assert.rejects(() => vsAdapter.createCleanTask!(tool, s, config, 'project'), /Name=Value/);
    await assert.rejects(() => vsAdapter.createCleanTask!(tool, s, config, 'all'), /Name=Value/);
    assert.ok(!argsOf(vsAdapter.createBuildTask(tool, s, config)).some((a) => a.startsWith('@')), 'not even in a preview');
  });

  it('R30-02: a Hangul path inside the configuration XML arrives intact — Build, Run, Clean agree', async () => {
    const s = sel('Debug', han);
    await vsAdapter.prepareInvocation!(han, s, none);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(han, s, none)), 0);
    const built = out('solution', 'h.exe');
    assert.ok(existsSync(built), 'MSBuild\'s own solution build found the project in its XML');
    vsAdapter.invalidateCache?.();
    const exe = await vsAdapter.resolveExecutable(han, s, none);
    assert.equal(exe.toLowerCase(), built.toLowerCase(), 'the response file carried the Hangul path');
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(han, s, none, 'project'))!), 0);
    assert.equal(existsSync(built), false, 'Clean removed what the build wrote');
  });

  it('R30-03: a pre-build event that remaps the configuration — Run follows the build', async () => {
    const s = sel('Debug', tool);
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    await vsAdapter.prepareInvocation!(tool, s, none); // warms the Debug path
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp', 'Retail')); // the pre-build's save
    assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, none)), 0);
    const built = out('x64', 'Retail', 'tool.exe');
    assert.ok(existsSync(built), 'the build used the new mapping');
    await vsAdapter.prepareRun!(tool, s, none); // the orchestrator's step after the build (R32-02)
    const run = vsAdapter.createRunTask(tool, s, none);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), built.toLowerCase());
  });

  it('R30-05: a blocked response-file folder does not stop a build through the solution', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const blocked = out('blocked-temp');
    mkdirSync(blocked);
    writeFileSync(join(blocked, 'devswitcher-vs'), 'a file where the folder should be');
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TEMP = blocked;
    process.env.TMP = blocked;
    try {
      vsAdapter.invalidateCache?.(); // a cold path cache: prepare has to evaluate
      const s = sel('Debug', tool);
      await vsAdapter.prepareInvocation!(tool, s, none);
      assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, none)), 0);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('R30-06: a same-size save with its modification time set back is still seen', async () => {
    const path = join(dir, 'under.sln');
    // Whole seconds, so the restored time is exactly the original (a Date round-trip can be
    // off by 100 ns on NTFS and would make the change visible by accident).
    const fixed = Math.floor(Date.now() / 1000) - 60;
    writeFileSync(path, underscoreSln('_ReviewApp'));
    utimesSync(path, fixed, fixed);
    const s = sel('Debug', tool);
    await vsAdapter.prepareInvocation!(tool, s, none);
    writeFileSync(path, underscoreSln('_ReviewApq')); // same length
    utimesSync(path, fixed, fixed); // a tool restoring the timestamp
    assert.equal(statSync(path).mtimeMs, fixed * 1000, 'same modification time as when it was read');
    const task = vsAdapter.createBuildTask(tool, s, none);
    assert.ok(argsOf(task).includes('/t:_ReviewApq'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
  });

  // R32-01: an imported value with a line break ended the property inside MSBuild and ran
  // a target from the path lookup. Every MSBuild call stops on it before MSBuild starts.
  it('R32-01: a property value with a line break stops every action before MSBuild runs', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    const evil: InvocationConfig = { compiler: { msbuildProperties: ['Marker=x\n-t:Evil', 'Ok=1'] } };
    const stops = /control characters/;
    await assert.rejects(() => vsAdapter.prepareInvocation!(tool, s, evil), stops);
    await assert.rejects(() => vsAdapter.prepareRun!(tool, s, evil), stops);
    await assert.rejects(() => vsAdapter.resolveExecutable(tool, s, evil), stops);
    await assert.rejects(() => vsAdapter.createCleanTask!(tool, s, evil, 'project'), stops);
    await assert.rejects(() => vsAdapter.createCleanTask!(tool, s, evil, 'all'), stops);
    // The settings-page preview builds the task without running it: the line is left out.
    const preview = argsOf(vsAdapter.createBuildTask(tool, s, evil));
    assert.ok(preview.includes('/p:Ok=1'), preview.join(' '));
    assert.ok(!preview.some((a) => /Marker|Evil/.test(a)), preview.join(' '));
  });

  // R32-02: the preview's createRunTask ran a synchronous MSBuild evaluation on each new
  // overlay. Now it reads the cache only; prepareRun evaluates, asynchronously.
  it('R32-02: createRunTask never evaluates; prepareRun does, and the run task then has the path', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Release', tool);
    const fresh: InvocationConfig = { compiler: { msbuildProperties: [`Fresh=${Date.now()}`] } };
    await vsAdapter.prepareInvocation!(tool, s, none); // a different overlay: no cache entry for `fresh`
    assert.throws(() => vsAdapter.createRunTask(tool, s, fresh), /No built executable path/);
    await vsAdapter.prepareRun!(tool, s, fresh);
    const run = vsAdapter.createRunTask(tool, s, fresh);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), out('x64', 'Retail', 'tool.exe').toLowerCase());
  });

  // R32-03: a watcher/Rescan clearing the caches during a build left Run reporting "no
  // executable" (the sync path could not find MSBuild again) and the build task with a
  // bare `msbuild`.
  it('R32-03: caches cleared mid-build — the build keeps MSBuild, Run re-probes and finds the path', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    await vsAdapter.prepareInvocation!(tool, s, none);
    vsAdapter.invalidateCache?.(); // the watcher, during the pre-build event
    const build = vsAdapter.createBuildTask(tool, s, none);
    const msbuild = (build.execution as vscode.ProcessExecution).process;
    assert.match(msbuild, /MSBuild\.exe$/i, 'the MSBuild found before, not a bare msbuild');
    assert.equal(await runToEnd(build), 0);
    vsAdapter.invalidateCache?.(); // and again after the build
    await vsAdapter.prepareRun!(tool, s, none);
    const run = vsAdapter.createRunTask(tool, s, none);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), out('x64', 'Debug', 'tool.exe').toLowerCase());
  });

  // R34-05: an NBSP / ideographic space in a member's folder cut the configuration XML inside
  // the response file (MSB1008) — the solution build worked, the path lookup and Clean did not.
  it('R34-05: a member folder with Unicode spaces — Build, Run path and project Clean agree', async () => {
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('before'));
    const s = sel('Debug', odd);
    await vsAdapter.prepareInvocation!(odd, s, none);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(odd, s, none)), 0);
    const built = out('solution', 'before.exe');
    assert.ok(existsSync(built), 'the solution build found the member');
    await vsAdapter.prepareRun!(odd, s, none);
    const run = vsAdapter.createRunTask(odd, s, none);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), built.toLowerCase(), 'the XML arrived whole');
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(odd, s, none, 'project'))!), 0);
    assert.equal(existsSync(built), false, 'Clean removed what the build wrote');
  });

  // R34-02: a pre-build event that rewrites only a property sheet keeps every key the same;
  // the build wrote after.exe and Run still started before.exe.
  it('R34-02: a property sheet changed by the pre-build — Run follows the build', async () => {
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('before'));
    const s = sel('Debug', odd);
    await vsAdapter.prepareInvocation!(odd, s, none);
    await vsAdapter.prepareRun!(odd, s, none); // an earlier Run evaluated before.exe
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('after')); // the pre-build's write
    assert.equal(await runToEnd(vsAdapter.createBuildTask(odd, s, none)), 0);
    const built = out('solution', 'after.exe');
    assert.ok(existsSync(built), 'the build used the new sheet');
    await vsAdapter.prepareRun!(odd, s, none);
    const run = vsAdapter.createRunTask(odd, s, none);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), built.toLowerCase());
  });

  // R34-01: an imported value with an NBSP ended the property inside MSBuild and started a
  // switch. Now the argument goes whole (in a quoted response file): `-t:Evil` stays text.
  it('R34-01: a property value with Unicode spaces stays one property in every call', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    const nbsp: InvocationConfig = { compiler: { msbuildProperties: ['Marker=x -t:Evil /t:Evil', 'Ok=1'] } };
    await vsAdapter.prepareInvocation!(tool, s, nbsp);
    // An unknown Evil target would fail the build with MSB4057: exit 0 means it stayed text.
    assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, nbsp)), 0);
    await vsAdapter.prepareRun!(tool, s, nbsp);
    assert.equal(
      (vsAdapter.createRunTask(tool, s, nbsp).execution as vscode.ProcessExecution).process.toLowerCase(),
      out('x64', 'Debug', 'tool.exe').toLowerCase(),
    );
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(tool, s, nbsp, 'project'))!), 0);
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(tool, s, nbsp, 'all'))!), 0);
  });

  // R36-01: the same NBSP property twice made two `@` of one content-named file — MSB1013.
  it('R36-01: a repeated property with Unicode spaces — one response file, MSBuild accepts it', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    const twice: InvocationConfig = { compiler: { msbuildProperties: ['M=x y', 'M=mid', 'M=x y'] } };
    await vsAdapter.prepareInvocation!(tool, s, twice);
    const build = vsAdapter.createBuildTask(tool, s, twice);
    assert.equal(argsOf(build).length, 1, argsOf(build).join(' '));
    assert.equal(await runToEnd(build), 0);
    await vsAdapter.prepareRun!(tool, s, twice);
    assert.equal(await runToEnd((await vsAdapter.createCleanTask!(tool, s, twice, 'project'))!), 0);
  });

  /** Run `body` with TEMP/TMP pointing at `temp` (os.tmpdir() reads them on each call). */
  async function withTemp(temp: string, body: () => Promise<void>): Promise<void> {
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    process.env.TEMP = temp;
    process.env.TMP = temp;
    try {
      await body();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  }

  // R36-02: a temp folder with an NBSP (no plain space) cut the `@path` itself — MSB1022 on
  // every retry. A build that needs a response file now stops first, naming the cause; one
  // through the solution that needs none still builds.
  it('R36-02: an NBSP temp folder — stops with the cause when a response file is needed, builds when not', async function () {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    // An NBSP and no plain space anywhere in the path (R38-05: a plain space would make it
    // passable) — so not under the fixture folder, whose name has one.
    if (/[ \t]/.test(tmpdir())) {
      this.skip(); // the system temp folder itself has a space: no such path can be made here
    }
    const temp = join(mkdtempSync(join(tmpdir(), 'dsnb-')), 't emp');
    mkdirSync(temp, { recursive: true });
    const s = sel('Debug', tool);
    const nbsp: InvocationConfig = { compiler: { msbuildProperties: ['M=x y'] } };
    await withTemp(temp, async () => {
      await assert.rejects(() => vsAdapter.prepareInvocation!(tool, s, nbsp), /U\+00A0.*TMP and TEMP/);
      await assert.rejects(() => vsAdapter.prepareRun!(tool, s, none), /U\+00A0/, 'the path lookup needs the context response file');
      await vsAdapter.prepareInvocation!(tool, s, none);
      assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, none)), 0, 'through the solution: no response file');
    });
  });

  // R36-03: a watcher/Rescan clearing the caches while prepareRun's evaluation ran left Run
  // without the path it had just found.
  it('R36-03: caches cleared during prepareRun — Run gets the path prepareRun found', async () => {
    writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
    const s = sel('Debug', tool);
    await vsAdapter.prepareInvocation!(tool, s, none);
    assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, none)), 0);
    const pending = vsAdapter.prepareRun!(tool, s, none);
    vsAdapter.invalidateCache?.(); // the watcher, while MSBuild evaluates
    await pending;
    const run = vsAdapter.createRunTask(tool, s, none);
    assert.equal((run.execution as vscode.ProcessExecution).process.toLowerCase(), out('x64', 'Debug', 'tool.exe').toLowerCase());
  });

  // R36-06: the settings preview of the build line wrote each edited value to a response file.
  it('R36-06: the settings preview writes nothing, and shows where the response file goes', async () => {
    const temp = out('preview-temp');
    mkdirSync(temp, { recursive: true });
    const s = sel('Debug', tool);
    await withTemp(temp, async () => {
      for (const value of ['x one', 'x two']) {
        const config: InvocationConfig = { compiler: { msbuildProperties: [`M=${value}`] } };
        const preview = argsOf(vsAdapter.createBuildTask(tool, s, config, { preview: true }));
        assert.ok(preview.includes(`/p:M=${value}`), preview.join(' '));
        assert.throws(() => vsAdapter.createRunTask(tool, s, config, { preview: true }), /No built executable path/);
      }
      assert.equal(existsSync(join(temp, 'devswitcher-vs')), false, 'no response file for a preview');
      // The same task for running does write it — the preview is what changed.
      vsAdapter.createBuildTask(tool, s, { compiler: { msbuildProperties: ['M=x one'] } });
      assert.equal(readdirSync(join(temp, 'devswitcher-vs')).length, 1);
    });
  });

  // R38-01 / R38-05: a temp folder with a plain space (a user name like "John Smith") — and
  // one with a plain space and an NBSP — through VS Code's own task spawner. With an NBSP
  // property the whole argv goes into one response file whose nested `@` path must be quoted.
  for (const [label, folderName] of [
    ['a plain space', 't emp'],
    ['a plain space and an NBSP', 't emp x'],
  ] as const) {
    it(`R38-01/05: a temp folder with ${label} — Build, Run path and project Clean succeed`, async () => {
      writeFileSync(join(dir, 'under.sln'), underscoreSln('_ReviewApp'));
      const temp = out(folderName);
      mkdirSync(temp, { recursive: true });
      const s = sel('Debug', tool);
      const nbsp: InvocationConfig = { compiler: { msbuildProperties: ['M=x y'] } };
      await withTemp(temp, async () => {
        await vsAdapter.prepareInvocation!(tool, s, nbsp);
        assert.equal(await runToEnd(vsAdapter.createBuildTask(tool, s, nbsp)), 0);
        await vsAdapter.prepareRun!(tool, s, nbsp); // the path lookup: nested context file
        assert.equal(
          (vsAdapter.createRunTask(tool, s, nbsp).execution as vscode.ProcessExecution).process.toLowerCase(),
          out('x64', 'Debug', 'tool.exe').toLowerCase(),
        );
        const clean = (await vsAdapter.createCleanTask!(tool, s, nbsp, 'project'))!;
        assert.equal(argsOf(clean).length, 1, 'the whole argv in one response file');
        assert.equal(await runToEnd(clean), 0);
      });
    });
  }

  // R38-04: the preview reused the path a finished Run had prepared, though a later Debug
  // had found a new one for the same selection.
  it('R38-04: the Run preview shows the latest evaluation, not what a Run prepared', async () => {
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('before'));
    const s = sel('Debug', odd);
    await vsAdapter.prepareInvocation!(odd, s, none);
    await vsAdapter.prepareRun!(odd, s, none); // a Run prepared before.exe (its task not made)
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('after'));
    vsAdapter.invalidateCache?.(); // a Rescan
    const debugPath = await vsAdapter.resolveExecutable(odd, s, none); // a Debug looks it up again
    assert.match(debugPath, /after\.exe$/i);
    const preview = vsAdapter.createRunTask(odd, s, none, { preview: true });
    assert.equal((preview.execution as vscode.ProcessExecution).process.toLowerCase(), debugPath.toLowerCase());
    writeFileSync(join(dir, ODD_DIR, 'path.props'), pathProps('before'));
  });
});
