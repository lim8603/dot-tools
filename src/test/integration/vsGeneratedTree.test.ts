import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { vsAdapter } from '../../adapters/vs/vsAdapter';
import { defaultVswherePath } from '../../adapters/vs/vsBridge';
import type { InvocationConfig, ProjectInfo, Selection } from '../../core/types';

const VC = '{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}';
const APP = '{C8800000-0000-0000-0000-000000000001}';

// A hand-written solution kept in `build/vs12/`, listing a project that lives outside it.
const SLN = [
  '',
  'Microsoft Visual Studio Solution File, Format Version 12.00',
  '# Visual Studio Version 17',
  `Project("${VC}") = "app", "..\\..\\app\\app.vcxproj", "${APP}"`,
  'EndProject',
  'Global',
  '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
  '\t\tDebug|x64 = Debug|x64',
  '\tEndGlobalSection',
  '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
  `\t\t${APP}.Debug|x64.ActiveCfg = Debug|x64`,
  `\t\t${APP}.Debug|x64.Build.0 = Debug|x64`,
  '\tEndGlobalSection',
  'EndGlobal',
  '',
].join('\r\n');

// The field report's shape: a property sheet named after the solution, imported only when it
// exists, feeding a preprocessor definition the code needs.
const PROPS = `<?xml version="1.0" encoding="utf-8"?>
<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <PropertyGroup><AppVersion>7</AppVersion></PropertyGroup>
</Project>
`;

function vcxproj(guid: string, extra: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemGroup Label="ProjectConfigurations">
    <ProjectConfiguration Include="Debug|x64"><Configuration>Debug</Configuration><Platform>x64</Platform></ProjectConfiguration>
  </ItemGroup>
  <PropertyGroup Label="Globals"><ProjectGuid>${guid}</ProjectGuid></PropertyGroup>
  <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props" />
  <PropertyGroup Label="Configuration"><ConfigurationType>Application</ConfigurationType><PlatformToolset>$(DefaultPlatformToolset)</PlatformToolset></PropertyGroup>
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
  <ItemDefinitionGroup>
    <ClCompile><PreprocessorDefinitions>APP_VERSION=$(AppVersion);%(PreprocessorDefinitions)</PreprocessorDefinitions></ClCompile>
  </ItemDefinitionGroup>`;

const APP_MAIN = `static_assert(APP_VERSION + 0 == 7, "solution property sheet was not imported");
int main() { return 0; }
`;

// What CMake's VS generator wrote (CMake 4.4.4, VS 18), tracked in fixtures/vs-generated.
// out/test/integration → the repository's src/test/fixtures (the host's cwd is VS Code's own).
const GEN = join(__dirname, '..', '..', '..', 'src', 'test', 'fixtures', 'vs-generated');
const NESTED = join(GEN, 'default');
// Regeneration suppressed: ALL_BUILD and a command-less custom target carry only NoUpgrade.
const SUPPRESSED = ['ALL_BUILD.vcxproj', 'empty.vcxproj', 'app.vcxproj'];
const GENERATED = [
  'CMakeCache.txt',
  'nested-demo.slnx',
  'ALL_BUILD.vcxproj',
  'ZERO_CHECK.vcxproj',
  'app/nested-app.vcxproj',
  'libs/mathlib/mathlib.vcxproj',
  'tools/cli/nested-cli.vcxproj',
  'CMakeFiles/4.4.2/VCTargetsPath.vcxproj',
  'CMakeFiles/4.4.2/CompilerIdCXX/CompilerIdCXX.vcxproj',
];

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

/** Collect the warnings an action shows, without showing them. */
async function warningsDuring(action: () => Promise<unknown>): Promise<string[]> {
  type Show = (message: string) => Thenable<unknown>;
  const window = vscode.window as unknown as Record<string, Show>;
  const original = window.showWarningMessage;
  const seen: string[] = [];
  window.showWarningMessage = (message: string) => {
    seen.push(message);
    return Promise.resolve(undefined);
  };
  try {
    await action();
  } finally {
    window.showWarningMessage = original;
  }
  return seen;
}

/**
 * TASK-088 / ADR-029 — field report on 1.5.2: CMake Tools configured a library into the
 * workspace's `build/`, where a hand-written solution already lived (`build/vs12/`). The VS
 * adapter dropped everything under the new CMakeCache.txt, the solution with it, so its
 * member built alone and lost `$(SolutionName)`. Scanned through the real workspace
 * (findFiles), built with real MSBuild.
 */
describe('VS manifests under a CMake build tree are judged by content (ADR-029)', function () {
  this.timeout(600000);
  let root: string;
  let rel: string;
  let projects: ProjectInfo[];
  const config: InvocationConfig = {};
  const sel = (projectId: string): Selection => ({ projectId, values: { profile: 'Debug', architecture: 'x64' } });

  before(async function () {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      this.skip();
    }
    rel = `ds-vsgen-${Date.now().toString(36)}`;
    root = join(folder!.uri.fsPath, rel);
    for (const file of GENERATED) {
      const to = join(root, 'build', ...file.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(NESTED, ...file.split('/')), to);
    }
    mkdirSync(join(root, 'build', 'vs12'), { recursive: true });
    mkdirSync(join(root, 'app'));
    mkdirSync(join(root, 'lone'));
    writeFileSync(join(root, 'build', 'vs12', 'acme.sln'), SLN);
    writeFileSync(join(root, 'build', 'vs12', 'PropertySheet.acme.props'), PROPS);
    writeFileSync(join(root, 'app', 'app.vcxproj'), vcxproj(APP, APP_EXTRA));
    writeFileSync(join(root, 'app', 'main.cpp'), APP_MAIN);
    // No solution lists this one, and it reads $(SolutionDir) — the case to warn about.
    writeFileSync(
      join(root, 'lone', 'lone.vcxproj'),
      vcxproj('{C8800000-0000-0000-0000-000000000002}', '  <PropertyGroup><OutDir>$(SolutionDir)out\\</OutDir></PropertyGroup>'),
    );
    writeFileSync(join(root, 'lone', 'main.cpp'), 'int main() { return 0; }\n');
    // R76-02: a generated tree whose solution the scan does not see (only its projects).
    mkdirSync(join(root, 'sup'));
    copyFileSync(join(NESTED, 'CMakeCache.txt'), join(root, 'sup', 'CMakeCache.txt'));
    for (const file of SUPPRESSED) {
      copyFileSync(join(GEN, 'suppressed', file), join(root, 'sup', file));
    }
    // R76-01: a Ninja tree holds no generated VS files — a hand solution whose hand project
    // happens to be called ALL_BUILD stays.
    mkdirSync(join(root, 'ninja'));
    copyFileSync(join(GEN, 'ninja-CMakeCache.txt'), join(root, 'ninja', 'CMakeCache.txt'));
    writeFileSync(
      join(root, 'ninja', 'tools.sln'),
      SLN.replace('"app", "..\\..\\app\\app.vcxproj"', '"ALL_BUILD", "ALL_BUILD.vcxproj"'),
    );
    writeFileSync(join(root, 'ninja', 'ALL_BUILD.vcxproj'), vcxproj('{C8800000-0000-0000-0000-000000000003}', ''));

    vsAdapter.invalidateCache?.();
    const manifests = await vscode.workspace.findFiles(`${rel}/**/*.{sln,slnx,vcxproj}`);
    projects = await vsAdapter.listProjects(manifests);
  });

  after(() => {
    vsAdapter.invalidateCache?.();
    if (root) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the hand-written solution and its member; drops what CMake generated', () => {
    const ids = projects.map((p) => p.id).sort();
    assert.deepEqual(ids, [
      `vs:${rel}/app/app.vcxproj`,
      `vs:${rel}/build/vs12/acme.sln`,
      `vs:${rel}/lone/lone.vcxproj`,
      `vs:${rel}/ninja/ALL_BUILD.vcxproj`,
      `vs:${rel}/ninja/tools.sln`,
    ]);
    const app = projects.find((p) => p.id === `vs:${rel}/app/app.vcxproj`);
    assert.equal(app?.parentId, `vs:${rel}/build/vs12/acme.sln`, 'the member belongs to its solution');
  });

  it('the member builds through its solution, so the solution-named property sheet is imported', async function () {
    if (process.platform !== 'win32' || !findMsbuild()) {
      this.skip();
    }
    const app = projects.find((p) => p.id === `vs:${rel}/app/app.vcxproj`)!;
    const warnings = await warningsDuring(() => vsAdapter.prepareInvocation!(app, sel(app.id), config));
    assert.deepEqual(warnings, [], 'a member that builds through its solution is not warned about');
    const task = vsAdapter.createBuildTask(app, sel(app.id), config);
    const args = (task.execution as vscode.ProcessExecution).args;
    assert.equal(args[0].toLowerCase(), join(root, 'build', 'vs12', 'acme.sln').toLowerCase());
    assert.ok(args.includes('/t:app'), args.join(' '));
    assert.equal(await runToEnd(task), 0, 'MSBuild failed — see the task terminal');
  });

  it('a project no solution lists, reading solution macros, is warned about once', async function () {
    if (process.platform !== 'win32' || !findMsbuild()) {
      this.skip();
    }
    const lone = projects.find((p) => p.id === `vs:${rel}/lone/lone.vcxproj`)!;
    const first = await warningsDuring(() => vsAdapter.prepareInvocation!(lone, sel(lone.id), config));
    assert.equal(first.length, 1, first.join('\n'));
    assert.match(first[0], /'lone' uses solution macros, but no solution in the workspace lists it/);
    assert.match(first[0], /MSBuild sets \$\(SolutionDir\) = the project's folder\./);
    const again = await warningsDuring(() => vsAdapter.prepareInvocation!(lone, sel(lone.id), config));
    assert.deepEqual(again, [], 'once per session');
  });
});
