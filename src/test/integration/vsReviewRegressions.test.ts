import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    dir = mkdtempSync(join(tmpdir(), 'ds vs review-'));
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
    dir = mkdtempSync(join(tmpdir(), 'ds-vs-pairs-'));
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
    }
  });
});
