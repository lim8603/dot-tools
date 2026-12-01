import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { vsAdapter } from '../../adapters/vs/vsAdapter';
import { defaultVswherePath } from '../../adapters/vs/vsBridge';
import type { InvocationConfig, ProjectInfo, Selection } from '../../core/types';

const VC = '{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}';
const FOLDER = '{2150E333-8FDC-42A3-9474-1A3956D46DE8}';
const APP = '{C3000000-0000-0000-0000-000000000001}';
const LIB = '{C3000000-0000-0000-0000-000000000002}';
const LIBS_FOLDER = '{C3000000-0000-0000-0000-0000000000F1}';

// app depends on My.Lib at solution level (ProjectDependencies); My.Lib sits in the
// solution folder "Libs" and is unchecked for Release|x64 (no Build.0).
const SLN = [
  '',
  'Microsoft Visual Studio Solution File, Format Version 12.00',
  '# Visual Studio Version 17',
  'VisualStudioVersion = 17.0.31903.59',
  'MinimumVisualStudioVersion = 10.0.40219.1',
  `Project("${VC}") = "app", "app\\app.vcxproj", "${APP}"`,
  '\tProjectSection(ProjectDependencies) = postProject',
  `\t\t${LIB} = ${LIB}`,
  '\tEndProjectSection',
  'EndProject',
  `Project("${VC}") = "My.Lib", "libs\\My.Lib\\My.Lib.vcxproj", "${LIB}"`,
  'EndProject',
  `Project("${FOLDER}") = "Libs", "Libs", "${LIBS_FOLDER}"`,
  'EndProject',
  'Global',
  '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
  '\t\tDebug|x64 = Debug|x64',
  '\t\tDebug|x86 = Debug|x86',
  '\t\tRelease|x64 = Release|x64',
  '\tEndGlobalSection',
  '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
  ...[APP, LIB].flatMap((guid) => [
    `\t\t${guid}.Debug|x64.ActiveCfg = Debug|x64`,
    `\t\t${guid}.Debug|x64.Build.0 = Debug|x64`,
    `\t\t${guid}.Debug|x86.ActiveCfg = Debug|Win32`,
    `\t\t${guid}.Debug|x86.Build.0 = Debug|Win32`,
    `\t\t${guid}.Release|x64.ActiveCfg = Release|x64`,
    ...(guid === APP ? [`\t\t${guid}.Release|x64.Build.0 = Release|x64`] : []),
  ]),
  '\tEndGlobalSection',
  '\tGlobalSection(NestedProjects) = preSolution',
  `\t\t${LIB} = ${LIBS_FOLDER}`,
  '\tEndGlobalSection',
  'EndGlobal',
  '',
].join('\r\n');

// The same app in an XML solution one folder down: x86 maps to Win32 by MSBuild's default.
const SLNX = `<Solution>
  <Configurations>
    <BuildType Name="Debug" />
    <Platform Name="x64" />
    <Platform Name="x86" />
  </Configurations>
  <Project Path="../app/app.vcxproj" />
</Solution>
`;

// The shape of the field report: a property sheet named after the solution, imported only
// when it exists, feeding PreprocessorDefinitions; OutDir under $(SolutionDir).
const PROPS = `<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><AppVersion>7</AppVersion></PropertyGroup>
</Project>
`;

function vcxproj(guid: string, type: string, extra: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemGroup Label="ProjectConfigurations">
    <ProjectConfiguration Include="Debug|Win32"><Configuration>Debug</Configuration><Platform>Win32</Platform></ProjectConfiguration>
    <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
    <ProjectConfiguration Include="Release|x64"><Configuration>Release</Configuration><Platform>x64</Platform></ProjectConfiguration>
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

const APP_EXTRA = `  <ImportGroup Label="PropertySheets">
    <Import Project="$(SolutionDir)PropertySheet.$(SolutionName).props" Condition="exists('$(SolutionDir)PropertySheet.$(SolutionName).props')" />
  </ImportGroup>
  <PropertyGroup><OutDir>$(SolutionDir)bin\\$(Platform)\\$(Configuration)\\</OutDir></PropertyGroup>
  <ItemDefinitionGroup>
    <ClCompile><PreprocessorDefinitions>APP_VERSION=$(AppVersion);APP_FLAVOR=$(AppFlavor);%(PreprocessorDefinitions)</PreprocessorDefinitions></ClCompile>
  </ItemDefinitionGroup>`;

// An empty APP_VERSION / APP_FLAVOR expands to `+ 0 == …` and fails the assertion — the
// compile-time analogue of the report's PREDEF(...) C4003 → C2059 failure.
const APP_MAIN = `static_assert(APP_VERSION + 0 == 7, "solution property sheet was not imported");
static_assert(APP_FLAVOR + 0 == 3, "user MSBuild property did not arrive");
int main() { return 0; }
`;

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

/** Run a task's own ProcessExecution (VS Code's spawn + quoting) and resolve its exit code.
 *  Scoped to the open workspace — the temp solution lives outside it. */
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
 * ADR-026 — a .vcxproj inside a solution builds through the solution, the way Visual Studio
 * builds one project; run/debug evaluate its path in the same solution context. Field
 * report on 1.4.0: built alone, `$(SolutionName)` / `$(SolutionDir)` were empty, a property
 * sheet import was skipped and the build failed. Real MSBuild, in a folder whose name has a
 * space, through VS Code's own task spawn.
 */
describe('VS solution members build in their solution context (ADR-026)', function () {
  this.timeout(600000);
  let dir: string;
  let msbuild: string;
  let app: ProjectInfo;
  let lib: ProjectInfo;
  let slnxApp: ProjectInfo;
  const config: InvocationConfig = { compiler: { msbuildProperties: ['AppFlavor=3'] } };
  const sel = (profile: string, architecture: string, projectId = 'vs:app/app.vcxproj'): Selection => ({
    projectId,
    values: { profile, architecture },
  });

  before(function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const found = findMsbuild();
    if (!found) {
      this.skip();
    }
    msbuild = found!;
    // The long form of the path: MSBuild reports paths long, and a temp folder can be an 8.3
    // short one (`C:\Users\RUNNER~1\...` on a CI runner) — the same file under another name.
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds vs ctx-')));
    mkdirSync(join(dir, 'app'));
    mkdirSync(join(dir, 'libs', 'My.Lib'), { recursive: true });
    mkdirSync(join(dir, 'x'));
    writeFileSync(join(dir, 'acme.sln'), SLN);
    writeFileSync(join(dir, 'PropertySheet.acme.props'), PROPS);
    writeFileSync(join(dir, 'x', 'acme2.slnx'), SLNX);
    writeFileSync(join(dir, 'x', 'PropertySheet.acme2.props'), PROPS);
    writeFileSync(join(dir, 'app', 'app.vcxproj'), vcxproj(APP, 'Application', APP_EXTRA));
    writeFileSync(join(dir, 'app', 'main.cpp'), APP_MAIN);
    writeFileSync(join(dir, 'libs', 'My.Lib', 'My.Lib.vcxproj'), vcxproj(LIB, 'StaticLibrary', ''));
    writeFileSync(join(dir, 'libs', 'My.Lib', 'main.cpp'), 'int lib_fn() { return 1; }\n');

    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(dir), name: 'acme', index: 0 };
    const member = (rel: string, parent: string, library?: boolean): ProjectInfo => ({
      id: `vs:${rel}`,
      name: rel.split('/').pop()!.replace(/\.vcxproj$/, ''),
      adapterId: 'vs',
      manifestPath: join(dir, ...rel.split('/')),
      workspaceFolder: folder,
      parentId: `vs:${parent}`,
      library,
    });
    app = member('app/app.vcxproj', 'acme.sln');
    lib = member('libs/My.Lib/My.Lib.vcxproj', 'acme.sln', true);
    slnxApp = member('app/app.vcxproj', 'x/acme2.slnx');
  });

  after(() => {
    vsAdapter.invalidateCache?.();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the fixture reproduces the report: the member built alone fails', () => {
    const plain = spawnSync(
      msbuild,
      [app.manifestPath, '/p:Configuration=Debug', '/p:Platform=x64', '/p:AppFlavor=3', '/nologo', '-v:q'],
      { cwd: join(dir, 'app'), encoding: 'utf8' },
    );
    assert.notEqual(plain.status, 0, 'without the solution context the build must fail');
    assert.match(plain.stdout, /solution property sheet was not imported/);
  });

  it('member chips list the solution configurations; Win32 is an alias of x86', async () => {
    const profiles = await vsAdapter.chips[0].listItems(app);
    const platforms = await vsAdapter.chips[1].listItems(app);
    assert.deepEqual(profiles.map((i) => i.id), ['Debug', 'Release']);
    assert.deepEqual(platforms.map((i) => [i.id, i.aliases]), [['x64', undefined], ['x86', ['Win32']]]);
  });

  it('builds through the solution with its target — dependencies first — and succeeds', async () => {
    const s = sel('Debug', 'x64');
    await vsAdapter.prepareInvocation!(app, s, config);
    const task = vsAdapter.createBuildTask(app, s, config);
    // VS Code hands the folder path back with a lower-case drive letter.
    assert.deepEqual([argsOf(task)[0].toLowerCase(), ...argsOf(task).slice(1)], [
      join(dir, 'acme.sln').toLowerCase(),
      '/p:Configuration=Debug',
      '/p:Platform=x64',
      '/p:AppFlavor=3',
      '/t:app',
      '/m',
      '/nologo',
    ]);
    assert.equal(await runToEnd(task), 0, 'MSBuild failed — see the task terminal');
    assert.ok(existsSync(join(dir, 'bin', 'x64', 'Debug', 'app.exe')), 'OutDir follows $(SolutionDir)');
    assert.ok(existsSync(join(dir, 'x64', 'Debug', 'My.Lib.lib')), 'the solution dependency was built first');
  });

  it('run/debug resolve exactly the file the solution build wrote', async () => {
    vsAdapter.invalidateCache?.(); // a fresh evaluation, not the one prepareInvocation cached
    const exe = await vsAdapter.resolveExecutable(app, sel('Debug', 'x64'), config);
    assert.equal(exe.toLowerCase(), join(dir, 'bin', 'x64', 'Debug', 'app.exe').toLowerCase());
  });

  it('a solution x86 builds the Win32 project, and the path follows the mapping', async () => {
    const s = sel('Debug', 'x86');
    await vsAdapter.prepareInvocation!(app, s, config);
    const task = vsAdapter.createBuildTask(app, s, config);
    assert.ok(argsOf(task).includes('/p:Platform=x86'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
    const exe = await vsAdapter.resolveExecutable(app, s, config);
    assert.equal(exe.toLowerCase(), join(dir, 'bin', 'Win32', 'Debug', 'app.exe').toLowerCase());
    assert.ok(existsSync(exe), 'the evaluated path is the built file');
  });

  it('a member nested in a solution folder builds by its cleansed target name', async () => {
    const s = sel('Debug', 'x64', lib.id);
    await vsAdapter.prepareInvocation!(lib, s, config);
    const task = vsAdapter.createBuildTask(lib, s, config);
    assert.ok(argsOf(task).includes('/t:Libs\\My_Lib'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
  });

  it('a member the solution configuration does not build stops with the reason', async () => {
    await assert.rejects(
      () => vsAdapter.prepareInvocation!(lib, sel('Release', 'x64', lib.id), config),
      /not built in the solution configuration Release\|x64/,
    );
  });

  // `/t:app:Clean` through the solution also cleans My.Lib (measured) — "this project only"
  // therefore calls the project itself, in its solution context (VS: Project Only → Clean Only).
  it('Clean of one member removes its own output and keeps its dependency', async () => {
    const s = sel('Debug', 'x64');
    await runToEnd(vsAdapter.createBuildTask(app, s, config)); // the earlier tests may have moved on
    assert.ok(existsSync(join(dir, 'bin', 'x64', 'Debug', 'app.exe')));
    const scopes = await vsAdapter.cleanScopes!(app, s, config);
    assert.match(scopes.find((x) => x.id === 'project')?.description ?? '', /"app\.vcxproj" \/t:Clean \(Debug\|x64\)/);
    const task = (await vsAdapter.createCleanTask!(app, s, config, 'project'))!;
    const args = argsOf(task);
    assert.equal(args[0].toLowerCase(), app.manifestPath.toLowerCase());
    assert.ok(args.includes('/p:SolutionName=acme') && args.includes('/t:Clean'), args.join(' '));
    assert.equal(await runToEnd(task), 0);
    assert.equal(existsSync(join(dir, 'bin', 'x64', 'Debug', 'app.exe')), false, 'app output removed');
    assert.ok(existsSync(join(dir, 'x64', 'Debug', 'My.Lib.lib')), 'the dependency kept its output');
  });

  it('a .slnx member builds through the .slnx and resolves its Win32 path', async () => {
    const s = sel('Debug', 'x86', slnxApp.id);
    await vsAdapter.prepareInvocation!(slnxApp, s, config);
    const task = vsAdapter.createBuildTask(slnxApp, s, config);
    assert.equal(argsOf(task)[0].toLowerCase(), join(dir, 'x', 'acme2.slnx').toLowerCase());
    assert.ok(argsOf(task).includes('/t:app'), argsOf(task).join(' '));
    assert.equal(await runToEnd(task), 0);
    const exe = await vsAdapter.resolveExecutable(slnxApp, s, config);
    assert.equal(exe.toLowerCase(), join(dir, 'x', 'bin', 'Win32', 'Debug', 'app.exe').toLowerCase());
    assert.ok(existsSync(exe), 'the evaluated path is the built file');
  });
});
