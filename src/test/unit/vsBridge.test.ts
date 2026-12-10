import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  VsBridge,
  type VsExec,
  classifyVsManifests,
  describePropertyLine,
  describeVcxprojType,
  filterGeneratedManifests,
  cmakeCacheGenerator,
  isCmakeGeneratedSolution,
  isCmakeGeneratedVcxproj,
  isLibraryVcxproj,
  mayHoldGeneratedVsFiles,
  solutionMacrosIn,
  standaloneMacroValue,
  manifestStem,
  msbuildArgv,
  msbuildBuildArgs,
  normalizeRelPath,
  parseMsbuildVersion,
  parseSlnProjects,
  parseSlnxProjects,
  parseTargetPathOutput,
  parseVcxprojConfigurations,
  resolveSlnRef,
  effectiveConfiguration,
  invalidMsbuildProperties,
  responseDirProblem,
  responseFile,
  memberUserProperties,
  msbuildEscape,
  solutionContextProperties,
  solutionProperties,
  targetPathArgs,
  userMsbuildProperties,
} from '../../adapters/vs/vsBridge';
import { parseSolution } from '../../adapters/vs/vsSolution';

const SLN = `Microsoft Visual Studio Solution File, Format Version 12.00
# Visual Studio Version 17
Project("{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}") = "app", "app\\app.vcxproj", "{11111111-1111-1111-1111-111111111111}"
EndProject
Project("{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}") = "mathlib", "mathlib\\mathlib.vcxproj", "{22222222-2222-2222-2222-222222222222}"
EndProject
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "tool", "tool\\tool.csproj", "{33333333-3333-3333-3333-333333333333}"
EndProject
Global
	GlobalSection(SolutionConfigurationPlatforms) = preSolution
		Debug|x64 = Debug|x64
		Release|x64 = Release|x64
		Debug|Win32 = Debug|Win32
	EndGlobalSection
EndGlobal
`;

const SLNX = `<Solution>
  <Configurations>
    <BuildType Name="Debug" />
    <BuildType Name="Release" />
    <Platform Name="x64" />
  </Configurations>
  <Project Path="app/app.vcxproj" />
  <Folder Name="/libs/">
    <Project Path="mathlib/mathlib.vcxproj" />
  </Folder>
  <Project Path="tool/tool.csproj" />
</Solution>
`;

const VCXPROJ_EXE = `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <ItemGroup Label="ProjectConfigurations">
    <ProjectConfiguration Include="Debug|x64">
      <Configuration>Debug</Configuration>
      <Platform>x64</Platform>
    </ProjectConfiguration>
    <ProjectConfiguration Include="Release|x64">
      <Configuration>Release</Configuration>
      <Platform>x64</Platform>
    </ProjectConfiguration>
  </ItemGroup>
  <PropertyGroup Condition="'$(Configuration)|$(Platform)'=='Debug|x64'" Label="Configuration">
    <ConfigurationType>Application</ConfigurationType>
  </PropertyGroup>
  <PropertyGroup Condition="'$(Configuration)|$(Platform)'=='Release|x64'" Label="Configuration">
    <ConfigurationType>Application</ConfigurationType>
  </PropertyGroup>
</Project>
`;

const VCXPROJ_LIB = VCXPROJ_EXE.replace(/Application/g, 'StaticLibrary');

describe('manifestStem', () => {
  it('strips the directory and the VS manifest extension', () => {
    assert.equal(manifestStem('src/demo/demo.sln'), 'demo');
    assert.equal(manifestStem('C:\\src\\demo\\app.vcxproj'), 'app');
    assert.equal(manifestStem('demo.slnx'), 'demo');
  });
});

describe('normalizeRelPath / resolveSlnRef', () => {
  it('normalizes separators and dot segments', () => {
    assert.equal(normalizeRelPath('a\\b\\..\\c\\.\\d'), 'a/c/d');
    assert.equal(normalizeRelPath('./app/app.vcxproj'), 'app/app.vcxproj');
  });
  it('resolves a solution-relative reference to workspace-relative', () => {
    assert.equal(resolveSlnRef('demo/demo.sln', 'app\\app.vcxproj'), 'demo/app/app.vcxproj');
    assert.equal(resolveSlnRef('demo.sln', 'app/app.vcxproj'), 'app/app.vcxproj');
    assert.equal(resolveSlnRef('sub/demo.sln', '..\\shared\\core.vcxproj'), 'shared/core.vcxproj');
  });
});

describe('filterGeneratedManifests (CMakeCache marker, ADR-021 · ADR-029)', () => {
  // The real output of CMake's VS generator (CMake 4.4.4, VS 18), tracked in fixtures/vs-generated.
  const GEN = join(process.cwd(), 'src', 'test', 'fixtures', 'vs-generated');
  const NESTED = join(GEN, 'default');
  const GENERATED = [
    'nested-demo.slnx',
    'ALL_BUILD.vcxproj',
    'ZERO_CHECK.vcxproj',
    'app/nested-app.vcxproj',
    'libs/mathlib/mathlib.vcxproj',
    'tools/cli/nested-cli.vcxproj',
    'CMakeFiles/4.4.2/VCTargetsPath.vcxproj',
    'CMakeFiles/4.4.2/CompilerIdCXX/CompilerIdCXX.vcxproj',
  ];
  const fixtureFiles = (prefix: string): Map<string, string> =>
    new Map(GENERATED.map((rel) => [`${prefix}${rel}`, readFileSync(join(NESTED, ...rel.split('/')), 'utf8')]));

  /** A reader over in-memory files that records what it was asked for. */
  function reader(files: Map<string, string>): { read: (rel: string) => Promise<string | undefined>; asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      read: async (rel) => {
        asked.push(rel);
        return files.get(rel);
      },
    };
  }

  // The field report's shape (TASK-088): another tool configured CMake into `build/`, where
  // a hand-written solution already lived (`build/vs12/`) listing a project outside it.
  const HAND_SLN = SLN.replace('"app\\app.vcxproj"', '"..\\..\\app\\app.vcxproj"');

  it('keeps a hand-written solution under a marker dir and drops what CMake generated there', async () => {
    const files = fixtureFiles('build/');
    files.set('build/vs12/acme.sln', HAND_SLN);
    files.set('app/app.vcxproj', VCXPROJ_EXE);
    const rels = [...files.keys()];
    const { read } = reader(files);
    const { kept } = await filterGeneratedManifests(rels, ['build'], read);
    assert.deepEqual(kept, ['build/vs12/acme.sln', 'app/app.vcxproj']);
  });

  it('the hand-written solution keeps its member, so the member is not left to build alone', async () => {
    const files = fixtureFiles('build/');
    files.set('build/vs12/acme.sln', HAND_SLN);
    files.set('app/app.vcxproj', VCXPROJ_EXE);
    const { kept, contents } = await filterGeneratedManifests([...files.keys()], ['build'], reader(files).read);
    const roles = classifyVsManifests(
      kept.map((rel) => ({
        rel,
        kind: (rel.endsWith('.sln') ? 'sln' : 'vcxproj') as 'sln' | 'vcxproj',
        content: contents.get(rel) ?? files.get(rel)!,
      })),
    );
    const app = roles.find((r) => r.rel === 'app/app.vcxproj');
    assert.equal(app?.role, 'sub');
    assert.equal(app?.parentRel, 'build/vs12/acme.sln');
  });

  it('drops a whole generated tree, members of the generated solution unread', async () => {
    const files = fixtureFiles('cmake/nested/build/');
    const { read, asked } = reader(files);
    const { kept, contents } = await filterGeneratedManifests([...files.keys()], ['cmake/nested/build'], read);
    assert.deepEqual(kept, []);
    assert.deepEqual(
      asked,
      ['cmake/nested/build/nested-demo.slnx', 'cmake/nested/build/ALL_BUILD.vcxproj'],
      'only the solution and its ALL_BUILD are read',
    );
    assert.equal(contents.size, 0, 'nothing dropped is kept in memory');
  });

  it('R76-02: a regeneration-suppressed tree is dropped even when its solution is not scanned', async () => {
    // ALL_BUILD and a command-less custom target carry only <VCProjectUpgraderObjectName>NoUpgrade.
    const suppressed = ['ALL_BUILD.vcxproj', 'empty.vcxproj', 'app.vcxproj'];
    const files = new Map(suppressed.map((f) => [`b/${f}`, readFileSync(join(GEN, 'suppressed', f), 'utf8')]));
    files.set('b/hand/tool.vcxproj', VCXPROJ_EXE);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read);
    assert.deepEqual(kept, ['b/hand/tool.vcxproj']);
  });

  it('R76-02: with its solution scanned the suppressed tree goes too', async () => {
    const files = new Map(
      ['Sample.slnx', 'ALL_BUILD.vcxproj', 'empty.vcxproj', 'app.vcxproj'].map((f) => [
        `b/${f}`,
        readFileSync(join(GEN, 'suppressed', f), 'utf8'),
      ]),
    );
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read);
    assert.deepEqual(kept, []);
  });

  it('R76-01: a hand project merely named ALL_BUILD does not make its solution generated', async () => {
    const sln = SLN.replace('"mathlib", "mathlib\\mathlib.vcxproj"', '"ALL_BUILD", "ALL_BUILD.vcxproj"');
    const files = new Map([
      ['b/x.sln', sln],
      ['b/ALL_BUILD.vcxproj', VCXPROJ_EXE],
      ['b/app/app.vcxproj', VCXPROJ_EXE],
    ]);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read);
    assert.deepEqual(kept, ['b/x.sln', 'b/ALL_BUILD.vcxproj', 'b/app/app.vcxproj']);
  });

  it('R76-01: CMake words inside an XML comment are not CMake output', async () => {
    const commented = VCXPROJ_EXE.replace(
      '<ItemGroup Label="ProjectConfigurations">',
      '<!-- depends on ZERO_CHECK; CMAKE_INTDIR=Debug; <VCProjectUpgraderObjectName>NoUpgrade</VCProjectUpgraderObjectName> -->\n  <ItemGroup Label="ProjectConfigurations">',
    );
    assert.equal(isCmakeGeneratedVcxproj(commented), false);
    const { kept } = await filterGeneratedManifests(['b/a.vcxproj'], ['b'], async () => commented);
    assert.deepEqual(kept, ['b/a.vcxproj']);
  });

  it('R76-04: a reference finds its exact spelling first; a differently cased file stays', async () => {
    // A case-sensitive Windows folder holding App.vcxproj (listed by the generated solution)
    // and app.vcxproj (a separate hand project).
    const gen = SLN.replace('"app", "app\\app.vcxproj"', '"App", "App.vcxproj"').replace(
      '"mathlib", "mathlib\\mathlib.vcxproj"',
      '"ALL_BUILD", "ALL_BUILD.vcxproj"',
    );
    const files = new Map([
      ['b/x.sln', gen],
      ['b/App.vcxproj', VCXPROJ_EXE],
      ['b/app.vcxproj', VCXPROJ_EXE],
    ]);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read, { ignoreCase: true });
    assert.deepEqual(kept, ['b/app.vcxproj']);
  });

  it('recognizes generated projects by content when no generated solution lists them', async () => {
    const files = fixtureFiles('b/');
    files.delete('b/nested-demo.slnx');
    files.set('b/hand/tool.vcxproj', VCXPROJ_EXE);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read);
    assert.deepEqual(kept, ['b/hand/tool.vcxproj']);
  });

  it('a generated .sln (classic format) is recognized by its ALL_BUILD project', async () => {
    const gen = SLN.replace('"mathlib", "mathlib\\mathlib.vcxproj"', '"ALL_BUILD", "ALL_BUILD.vcxproj"');
    const files = new Map([['b/x.sln', gen], ['b/app/app.vcxproj', VCXPROJ_EXE]]);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['b'], reader(files).read);
    assert.deepEqual(kept, []);
  });

  it('judges only below a marker: outside manifests are kept unread', async () => {
    const files = new Map([['demo/demo.sln', SLN], ['demo/app/app.vcxproj', VCXPROJ_EXE]]);
    const { read, asked } = reader(files);
    const { kept } = await filterGeneratedManifests([...files.keys()], ['build'], read);
    assert.deepEqual(kept, ['demo/demo.sln', 'demo/app/app.vcxproj']);
    assert.deepEqual(asked, []);
  });

  it('does not confuse sibling dirs sharing a prefix', async () => {
    const { kept } = await filterGeneratedManifests(['build2/a.vcxproj'], ['build'], async () => undefined);
    assert.deepEqual(kept, ['build2/a.vcxproj']);
  });

  it('a workspace-root marker judges everything by content', async () => {
    const files = fixtureFiles('');
    files.set('a.sln', SLN);
    files.set('app/app.vcxproj', VCXPROJ_EXE);
    const { kept } = await filterGeneratedManifests([...files.keys()], [''], reader(files).read);
    assert.deepEqual(kept, ['a.sln', 'app/app.vcxproj']);
  });

  it('an unreadable manifest under a marker is kept (the caller skips it on its own read)', async () => {
    const { kept } = await filterGeneratedManifests(['b/x.sln', 'b/y.vcxproj'], ['b'], async () => undefined);
    assert.deepEqual(kept, ['b/x.sln', 'b/y.vcxproj']);
  });

  it('matches generated-solution members ignoring case when asked (Windows)', async () => {
    const files = fixtureFiles('b/');
    const rels = [...files.keys()].map((rel) => (rel === 'b/app/nested-app.vcxproj' ? 'b/APP/Nested-App.vcxproj' : rel));
    const { read, asked } = reader(new Map(rels.map((rel, i) => [rel, [...files.values()][i]])));
    const { kept } = await filterGeneratedManifests(rels, ['b'], read, { ignoreCase: true });
    assert.deepEqual(kept, []);
    assert.equal(asked.includes('b/APP/Nested-App.vcxproj'), false);
  });

  it('no markers keeps everything', async () => {
    const { kept } = await filterGeneratedManifests(['a.sln'], [], async () => undefined);
    assert.deepEqual(kept, ['a.sln']);
  });
});

describe('isCmakeGeneratedVcxproj / isCmakeGeneratedSolution / solutionMacrosIn (ADR-029)', () => {
  it('hand-written projects and solutions are not CMake output', () => {
    assert.equal(isCmakeGeneratedVcxproj(VCXPROJ_EXE), false);
    assert.equal(isCmakeGeneratedSolution(SLN, 'sln'), false);
    assert.equal(isCmakeGeneratedSolution(SLNX, 'slnx'), false);
  });
  it('lists the solution macros a project reads, once each, in first-use order', () => {
    const content =
      '<Import Project="$(SolutionDir)PropertySheet.user.$(SolutionName).props" />' +
      '<OutDir>$(solutiondir)bin\\</OutDir><X>$( SolutionPath )</X>';
    assert.deepEqual(solutionMacrosIn(content), ['SolutionDir', 'SolutionName', 'SolutionPath']);
    assert.deepEqual(solutionMacrosIn(VCXPROJ_EXE), []);
  });
  it('R76-03: a macro only in an XML comment is not a use', () => {
    assert.deepEqual(solutionMacrosIn('<!-- $(SolutionName) --><OutDir>$(SolutionExt)</OutDir>'), ['SolutionExt']);
  });
  it('R76-03: the standalone values are what MSBuild 18 sets (SolutionExt = .sln)', () => {
    assert.equal(standaloneMacroValue('SolutionDir'), "the project's folder");
    assert.equal(standaloneMacroValue('SolutionExt'), '.sln');
    for (const name of ['SolutionName', 'SolutionPath', 'SolutionFileName']) {
      assert.equal(standaloneMacroValue(name), '*Undefined*');
    }
  });
  it('R76-01: only a Visual Studio generator tree can hold generated VS files', () => {
    const vs = readFileSync(join(process.cwd(), 'src', 'test', 'fixtures', 'vs-generated', 'default', 'CMakeCache.txt'), 'utf8');
    const ninja = readFileSync(join(process.cwd(), 'src', 'test', 'fixtures', 'vs-generated', 'ninja-CMakeCache.txt'), 'utf8');
    assert.equal(cmakeCacheGenerator(vs), 'Visual Studio 18 2026');
    assert.equal(cmakeCacheGenerator(ninja), 'Ninja Multi-Config');
    assert.equal(mayHoldGeneratedVsFiles(cmakeCacheGenerator(vs)), true);
    assert.equal(mayHoldGeneratedVsFiles(cmakeCacheGenerator(ninja)), false);
    assert.equal(mayHoldGeneratedVsFiles(undefined), true, 'unknown: let the content decide');
  });
});

describe('parseSlnProjects / parseSlnxProjects', () => {
  it('reads every referenced project path from a classic .sln', () => {
    assert.deepEqual(parseSlnProjects(SLN), [
      'app/app.vcxproj',
      'mathlib/mathlib.vcxproj',
      'tool/tool.csproj',
    ]);
  });
  it('reads Path attributes from an XML .slnx (folders included)', () => {
    assert.deepEqual(parseSlnxProjects(SLNX), [
      'app/app.vcxproj',
      'mathlib/mathlib.vcxproj',
      'tool/tool.csproj',
    ]);
  });
});

describe('solution configuration lists (parseSolution, ADR-026)', () => {
  it('reads the SolutionConfigurationPlatforms section of a .sln', () => {
    const { configurations, platforms } = parseSolution(SLN, 'sln');
    assert.deepEqual(configurations, ['Debug', 'Release']);
    assert.deepEqual(platforms, ['x64', 'Win32']);
  });
  it('reads BuildType/Platform elements of a .slnx', () => {
    const { configurations, platforms } = parseSolution(SLNX, 'slnx');
    assert.deepEqual(configurations, ['Debug', 'Release']);
    assert.deepEqual(platforms, ['x64']);
  });
  it('degrades to empty lists on a .sln without the sections', () => {
    const { configurations, platforms, members } = parseSolution('garbage', 'sln');
    assert.deepEqual({ configurations, platforms, members }, { configurations: [], platforms: [], members: [] });
  });
});

describe('parseVcxprojConfigurations / isLibraryVcxproj / describeVcxprojType', () => {
  it('reads ProjectConfigurations pairs, deduped', () => {
    const { configurations, platforms } = parseVcxprojConfigurations(VCXPROJ_EXE);
    assert.deepEqual(configurations, ['Debug', 'Release']);
    assert.deepEqual(platforms, ['x64']);
  });
  it('classifies Application as runnable and StaticLibrary as library', () => {
    assert.equal(isLibraryVcxproj(VCXPROJ_EXE), false);
    assert.equal(isLibraryVcxproj(VCXPROJ_LIB), true);
    assert.equal(describeVcxprojType(VCXPROJ_EXE), undefined);
    assert.equal(describeVcxprojType(VCXPROJ_LIB), 'static library');
  });
  it('no ConfigurationType reads as runnable (fail-open)', () => {
    assert.equal(isLibraryVcxproj('<Project></Project>'), false);
  });
});

describe('classifyVsManifests (A안: vcxproj only, solutions as roots)', () => {
  it('makes the solution a root, its detected vcxprojs subs, and ignores csproj refs', () => {
    const roles = classifyVsManifests([
      { rel: 'demo/demo.sln', kind: 'sln', content: SLN },
      { rel: 'demo/app/app.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
      { rel: 'demo/mathlib/mathlib.vcxproj', kind: 'vcxproj', content: VCXPROJ_LIB },
    ]);
    const byRel = new Map(roles.map((r) => [r.rel, r]));
    assert.equal(byRel.get('demo/demo.sln')?.role, 'root');
    assert.equal(byRel.get('demo/app/app.vcxproj')?.role, 'sub');
    assert.equal(byRel.get('demo/app/app.vcxproj')?.parentRel, 'demo/demo.sln');
    assert.equal(byRel.get('demo/app/app.vcxproj')?.library, false);
    assert.equal(byRel.get('demo/mathlib/mathlib.vcxproj')?.role, 'sub');
    assert.equal(byRel.get('demo/mathlib/mathlib.vcxproj')?.library, true);
    assert.equal(roles.length, 3); // the csproj reference produced no entry
  });
  it('a vcxproj referenced by no solution stands alone as a root', () => {
    const roles = classifyVsManifests([
      { rel: 'standalone/tool.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
    ]);
    assert.deepEqual(roles, [
      { rel: 'standalone/tool.vcxproj', kind: 'vcxproj', role: 'root', parentRel: undefined, library: false },
    ]);
  });
  it('drops a solution whose references match no detected vcxproj (C#-only)', () => {
    const csharpOnly = 'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "tool", "tool\\tool.csproj", "{3}"';
    const roles = classifyVsManifests([{ rel: 'cs/cs.sln', kind: 'sln', content: csharpOnly }]);
    assert.deepEqual(roles, []);
  });
  it('R28-06: on Windows a reference differing only in case still makes the project a member', () => {
    const slnx = '<Solution><Project Path="APP/APP.VCXPROJ" /></Solution>';
    const entries: Parameters<typeof classifyVsManifests>[0] = [
      { rel: 'w.slnx', kind: 'slnx', content: slnx },
      { rel: 'app/app.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
    ];
    const sub = classifyVsManifests(entries, { ignoreCase: true }).find((r) => r.kind === 'vcxproj');
    assert.deepEqual([sub?.rel, sub?.role, sub?.parentRel], ['app/app.vcxproj', 'sub', 'w.slnx'], 'keeps the file\'s own spelling');
    // Case-sensitive file systems keep exact matching.
    assert.equal(classifyVsManifests(entries).find((r) => r.kind === 'vcxproj')?.role, 'root');
  });
  it('R30-08: two real files differing only in case stay two projects, each with its solution', () => {
    const entries: Parameters<typeof classifyVsManifests>[0] = [
      { rel: 'a.slnx', kind: 'slnx', content: '<Solution><Project Path="App.vcxproj" /></Solution>' },
      { rel: 'b.slnx', kind: 'slnx', content: '<Solution><Project Path="app.vcxproj" /></Solution>' },
      { rel: 'c.slnx', kind: 'slnx', content: '<Solution><Project Path="APP.vcxproj" /></Solution>' },
      { rel: 'App.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
      { rel: 'app.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
    ];
    const roles = classifyVsManifests(entries, { ignoreCase: true });
    assert.deepEqual(
      roles.filter((r) => r.kind === 'vcxproj').map((r) => [r.rel, r.parentRel]),
      [
        ['App.vcxproj', 'a.slnx'],
        ['app.vcxproj', 'b.slnx'],
      ],
    );
    // `APP.vcxproj` matches both ignoring case — ambiguous, so c.slnx claims neither.
    assert.deepEqual(roles.filter((r) => r.role === 'root').map((r) => r.rel), ['a.slnx', 'b.slnx']);
  });
  it('a vcxproj referenced by two solutions belongs to the first in rel order', () => {
    const ref = 'Project("{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}") = "app", "app\\app.vcxproj", "{1}"';
    const roles = classifyVsManifests([
      { rel: 'b.sln', kind: 'sln', content: ref },
      { rel: 'a.sln', kind: 'sln', content: ref },
      { rel: 'app/app.vcxproj', kind: 'vcxproj', content: VCXPROJ_EXE },
    ]);
    const sub = roles.find((r) => r.rel === 'app/app.vcxproj');
    assert.equal(sub?.parentRel, 'a.sln');
    // b.sln keeps no members → dropped; only a.sln + the sub remain.
    assert.deepEqual(roles.filter((r) => r.role === 'root').map((r) => r.rel), ['a.sln']);
  });
});

describe('msbuild argument assembly', () => {
  it('build args carry the manifest, configuration, platform, /m and /nologo', () => {
    assert.deepEqual(msbuildBuildArgs('C:\\src\\demo\\demo.sln', 'Debug', 'x64'), [
      'C:\\src\\demo\\demo.sln',
      '/p:Configuration=Debug',
      '/p:Platform=x64',
      '/m',
      '/nologo',
    ]);
  });
  it('targetPath args use -getProperty (evaluation only)', () => {
    assert.deepEqual(targetPathArgs('app.vcxproj', 'Release', 'Win32'), [
      'app.vcxproj',
      '-getProperty:TargetPath',
      '-p:Configuration=Release',
      '-p:Platform=Win32',
    ]);
  });
  it('solution macros match what msbuild x.sln hands each project (ADR-026)', () => {
    assert.deepEqual(solutionProperties('C:\\src\\my demo\\demo.sln'), [
      'SolutionDir=C:\\src\\my demo\\',
      'SolutionExt=.sln',
      'SolutionFileName=demo.sln',
      'SolutionName=demo',
      'SolutionPath=C:\\src\\my demo\\demo.sln',
    ]);
    // .slnx and a dotted solution name: only the last extension is the extension.
    assert.deepEqual(solutionProperties('D:/w/Acme.Core.slnx').slice(1, 4), [
      'SolutionExt=.slnx',
      'SolutionFileName=Acme.Core.slnx',
      'SolutionName=Acme.Core',
    ]);
    // A ; or , in the path would split /p: — escaped the way MSBuild unescapes.
    assert.equal(solutionProperties('C:\\a;b,c\\100%\\x.sln')[0], 'SolutionDir=C:\\a%3Bb%2Cc\\100%25\\');
  });
  it('R26-02: a member called directly gets all seven properties a solution build hands it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    try {
      const xml = '<SolutionConfiguration>\r\n  <P a="1;2">Debug|x64</P>\r\n</SolutionConfiguration>';
      const ctx = solutionContextProperties('C:\\s\\demo.sln', xml);
      assert.deepEqual(ctx.properties.map((p) => p.split('=')[0]), [
        'BuildingSolutionFile',
        'SolutionDir',
        'SolutionExt',
        'SolutionFileName',
        'SolutionName',
        'SolutionPath',
      ]);
      // R28-01: the configuration XML travels in a response file, whitespace escaped too;
      // R30-02: with a UTF-8 BOM, or MSBuild reads it in the ANSI code page.
      // R34-04: assembling the context writes nothing; the file is written right before MSBuild.
      assert.deepEqual(readdirSync(dir), []);
      assert.deepEqual(ctx.responseProperties, [
        'CurrentSolutionConfigurationContents=<SolutionConfiguration>%0D%0A  <P a=%221%3B2%22>Debug|x64</P>%0D%0A</SolutionConfiguration>',
      ]);
      const file = responseFile(ctx.responseProperties, dir);
      assert.match(file, /ctx-[0-9a-f]{40}\.rsp$/);
      // R34-05: the value in quotes — inside a response file MSBuild splits on every Unicode
      // whitespace character outside quotes.
      assert.equal(
        readFileSync(file, 'utf8'),
        '\uFEFF-p:CurrentSolutionConfigurationContents="<SolutionConfiguration>%0D%0A%20%20<P%20a=%221%3B2%22>Debug|x64</P>%0D%0A</SolutionConfiguration>"\r\n',
      );
      assert.equal(responseFile(solutionContextProperties('C:\\s\\demo.sln', xml).responseProperties, dir), file, 'same content → same file');
      assert.equal(msbuildEscape('a%b'), 'a%25b');
      // Response files are their own argument, before the properties — never from a property.
      assert.deepEqual(msbuildBuildArgs('a.vcxproj', 'D', 'x64', ['A=1'], undefined, ['C:\\t\\x.rsp']).slice(3, 5), ['@C:\\t\\x.rsp', '/p:A=1']);
      assert.deepEqual(targetPathArgs('a.vcxproj', 'D', 'x64', ['A=1'], ['C:\\t\\x.rsp']).slice(4), ['@C:\\t\\x.rsp', '-p:A=1']);
      assert.deepEqual(msbuildBuildArgs('a.vcxproj', 'D', 'x64', ['@evil.rsp']).slice(3, 4), ['/p:@evil.rsp'], 'a property stays a property');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('R26-04: the user\'s Configuration / Platform pick the solution configuration, last one wins', () => {
    const eff = (lines: string[]): { configuration: string; platform: string } =>
      effectiveConfiguration('Debug', 'x86', userMsbuildProperties(lines));
    assert.deepEqual(eff([]), { configuration: 'Debug', platform: 'x86' });
    assert.deepEqual(eff(['Configuration=Release', 'platform=x64']), { configuration: 'Release', platform: 'x64' });
    assert.deepEqual(eff(['Configuration=Ship', 'Configuration=Release']), { configuration: 'Release', platform: 'x86' });
    // …and do not reach the member as such: the solution's mapping decides its own.
    assert.deepEqual(memberUserProperties(userMsbuildProperties(['A=1', 'Configuration=Ship', 'Platform=x64', 'C=2'])), ['A=1', 'C=2']);
  });
  // R28-02 (measured on MSBuild 18.12): on the command line `Marker=test,Configuration=Release`
  // is two properties, `Re%6Cease` is `Release`, and a `"` makes the split depend on the
  // spawner. One property per line, value as written, keeps MSBuild and the model in step.
  it('R28-02: one property per line, the value as written; MSBuild and the model read the same', () => {
    assert.deepEqual(userMsbuildProperties(['Marker=test,Configuration=Release', 'D=A;B', 'Q="x;y"', 'E=x%3By']), [
      'Marker=test%2CConfiguration=Release',
      'D=A%3BB',
      'Q=%22x%3By%22',
      'E=x%3By',
    ]);
    const eff = (lines: string[]): { configuration: string; platform: string } =>
      effectiveConfiguration('Debug', 'x64', userMsbuildProperties(lines));
    assert.deepEqual(eff(['Marker=test,Configuration=Release']), { configuration: 'Debug', platform: 'x64' }, 'one property: Marker');
    assert.deepEqual(eff(['Marker="part;rest";Configuration=Release']), { configuration: 'Debug', platform: 'x64' });
    assert.deepEqual(eff(['Configuration=Re%6Cease']), { configuration: 'Release', platform: 'x64' }, "%XX is MSBuild's escape");
  });
  // R30-01 / R30-09: a line that is not Name=Value with a valid name never reaches MSBuild
  // — an imported `@file` would otherwise be a response file of arbitrary switches.
  it('R30-01/09: only valid Name=Value lines pass; the rest are named for the adapter to stop on', () => {
    const lines = ['@C:\\evil.rsp', 'Configuration', '=x', '1A=2', 'A B=1', '-t:Evil', 'Ok=1', '/p:_X-y_z=2', '@A=1'];
    assert.deepEqual(userMsbuildProperties(lines), ['Ok=1', '_X-y_z=2']);
    assert.deepEqual(invalidMsbuildProperties(lines), ['@C:\\evil.rsp', 'Configuration', '=x', '1A=2', 'A B=1', '-t:Evil', '@A=1']);
    assert.deepEqual(invalidMsbuildProperties(['A=1', '  ', 'B=2']), []);
    // A bare Configuration line is not silently dropped from the member path either.
    assert.deepEqual(memberUserProperties(userMsbuildProperties(['Configuration', 'A=1'])), ['A=1']);
  });
  // R32-01 (measured on MSBuild 18.12): CR, LF, CRLF, VT and FF inside an argument end it —
  // an imported value `x<LF>-t:Evil` ran the Evil target from the path lookup. Typing cannot
  // put one in a line; an imported profile can. Any control character makes the line invalid.
  it('R32-01: a control character anywhere in the line makes it invalid', () => {
    const lines = ['A=x\n-t:Evil', 'B=x\r\n/t:Evil', 'C=x\vy', 'D=x\fy', 'E=x\ty', 'F=x\u0000', 'G=x\u007F', 'H=x%0Ay'];
    assert.deepEqual(userMsbuildProperties(lines), ['H=x%0Ay'], 'only the %XX-escaped line passes');
    assert.equal(invalidMsbuildProperties(lines).length, 7);
    assert.equal(describePropertyLine('A=x\r\n-t:Evil\u000B'), 'A=x\\r\\n-t:Evil\\x0B');
  });
  // R34-01 · R34-05 (measured on MSBuild 18.12): every Unicode White_Space character from
  // U+0020 up splits an unquoted argument; the spawner protects only the space and the tab;
  // a quoted value inside a response file arrives whole.
  it('R34-01/05 · R36-01: with an argument MSBuild would split, the whole argv goes, quoted, into one response file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    try {
      const breaks = ['\u0085', '\u00A0', '\u1680', '\u2000', '\u200A', '\u2028', '\u2029', '\u202F', '\u205F', '\u3000'];
      for (const c of breaks) {
        const argv = msbuildArgv([`C:\\a${c}b\\p.vcxproj`, '/p:Configuration=Debug', '@C:\\t\\ctx.rsp', `/p:Marker=x${c}-t:Evil`, '/t:My App', '/m'], dir);
        assert.equal(argv.length, 1, 'one response file for the whole call');
        assert.equal(
          readFileSync(argv[0].slice(1), 'utf8'),
          `\uFEFF"C:\\a${c}b\\p.vcxproj"\r\n/p:Configuration="Debug"\r\n@C:\\t\\ctx.rsp\r\n/p:Marker="x${c}-t:Evil"\r\n"/t:My App"\r\n/m\r\n`,
        );
      }
      // R36-01: the same argument twice made two `@` of one content-named file (MSB1013).
      const twice = msbuildArgv(['p.vcxproj', '/p:M=x\u00A0y', '/p:M=mid', '/p:M=x\u00A0y'], dir);
      assert.equal(twice.length, 1);
      assert.equal(readFileSync(twice[0].slice(1), 'utf8'), '\uFEFFp.vcxproj\r\n/p:M="x\u00A0y"\r\n/p:M="mid"\r\n/p:M="x\u00A0y"\r\n', 'order and repeats kept');
      // Space, tab, U+200B and U+FEFF are not split on (or the spawner quotes them): unchanged.
      assert.deepEqual(msbuildArgv(['/p:A=a b', '/p:B=a\tb', '/p:C=a\u200Bb', '/p:D=a\uFEFFb'], dir), ['/p:A=a b', '/p:B=a\tb', '/p:C=a\u200Bb', '/p:D=a\uFEFFb']);
      // A trailing backslash would escape the closing quote (measured) — written %5C.
      const [dirProp] = msbuildArgv(['/p:SolutionDir=C:\\a\u00A0b\\'], dir);
      assert.equal(readFileSync(dirProp.slice(1), 'utf8'), '\uFEFF/p:SolutionDir="C:\\a\u00A0b%5C"\r\n');
      // A user value cannot add a switch: an imported NBSP stays inside the one property.
      assert.deepEqual(userMsbuildProperties(['Marker=x\u00A0-t:Evil']), ['Marker=x\u00A0-t:Evil']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  // R38-01 (measured): inside the whole-argv response file nobody quotes for us — a plain
  // space in the temp folder cut the nested `@path` of DevSwitcher's own response file.
  it('R38-01: a nested response-file path with whitespace is quoted inside the response file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    try {
      const [file] = msbuildArgv(['p.vcxproj', '@C:\\Users\\John Smith\\Temp\\ctx.rsp', '@C:\\t\\plain.rsp', '/p:M=x\u00A0y'], dir);
      assert.equal(
        readFileSync(file.slice(1), 'utf8'),
        '\uFEFFp.vcxproj\r\n@"C:\\Users\\John Smith\\Temp\\ctx.rsp"\r\n@C:\\t\\plain.rsp\r\n/p:M="x\u00A0y"\r\n',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  // R38-05 (measured): the spawner quotes an argument with a plain space or tab, so a temp
  // folder with one of those and an NBSP is handed to MSBuild whole; only a folder MSBuild
  // would split that has neither is refused.
  it('R38-05: only a temp folder with a splitting character and no plain space or tab is refused', () => {
    assert.match(responseDirProblem('C:\\Temp\\a\u00A0b') ?? '', /U\+00A0/);
    assert.match(responseDirProblem('C:\\Temp\\a\u3000b') ?? '', /U\+3000/);
    assert.equal(responseDirProblem('C:\\Users\\John Smith\\a\u00A0b'), undefined, 'a plain space and an NBSP');
    assert.equal(responseDirProblem('C:\\Temp\\a\tb\u2028c'), undefined, 'a tab and U+2028');
    assert.equal(responseDirProblem('C:\\Users\\John Smith\\Temp'), undefined);
    assert.equal(responseDirProblem('C:\\Temp'), undefined);
  });
  // R36-02 (measured): a temp folder with an NBSP and no plain space cut the `@path` itself
  // (MSB1022 on every retry). It stops before MSBuild, naming the folder and the fix.
  it('R36-02: a temp folder MSBuild cannot be handed stops with the cause, writing nothing', () => {
    const base = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    try {
      const bad = join(base, 'a b');
      assert.match(responseDirProblem(bad) ?? '', /U\+00A0.*TMP and TEMP/);
      assert.equal(responseDirProblem(join(base, 'a b')), undefined, 'a plain space is quoted by the spawner');
      assert.throws(() => msbuildArgv(['p.vcxproj', '/p:M=x y'], bad), /U\+00A0/);
      assert.throws(() => responseFile(['A=1'], bad), /U\+00A0/);
      assert.deepEqual(readdirSync(base), [], 'the folder was not even created');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
  // R32-06 (measured on MSBuild 18.12): `A.B` is refused with MSB4177; `A-B` and `A_B` pass.
  it('R32-06: a property name with "." is invalid, as MSBuild treats it', () => {
    assert.deepEqual(userMsbuildProperties(['A.B=1', 'A-B=1', 'A_B=1', '한글=1', 'é=1']), ['A-B=1', 'A_B=1']);
    assert.deepEqual(invalidMsbuildProperties(['A.B=1', 'A-B=1', 'A_B=1', '한글=1', 'é=1']), ['A.B=1', '한글=1', 'é=1']);
  });
  // R32-05: a write that fails part-way (ENOSPC) left its temp file, and so did a killed
  // process; the next write neither reused nor removed it.
  it('R32-05: a failed write leaves no temp file; abandoned temp files are swept, fresh ones kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    const fs = require('node:fs') as typeof import('node:fs');
    const realWrite = fs.writeFileSync;
    try {
      fs.writeFileSync = ((path: string, data: string, options: unknown) => {
        realWrite(path, String(data).slice(0, 3), options as 'utf8'); // part of it lands
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }) as typeof fs.writeFileSync;
      assert.throws(() => responseFile(['A=1'], dir), /ENOSPC/);
      fs.writeFileSync = realWrite;
      assert.deepEqual(readdirSync(dir), [], 'the partial temp file was removed');

      const hash = 'a'.repeat(40);
      const old = join(dir, `ctx-${hash}.rsp.1.dead.tmp`);
      const fresh = join(dir, `ctx-${hash}.rsp.2.live.tmp`);
      const other = join(dir, 'someone-else.tmp');
      for (const file of [old, fresh, other]) {
        writeFileSync(file, 'x');
      }
      const longAgo = Date.now() / 1000 - 3600;
      utimesSync(old, longAgo, longAgo);
      utimesSync(other, longAgo, longAgo);
      const written = responseFile(['A=1'], dir);
      assert.deepEqual(readdirSync(dir).sort(), [basename(fresh), basename(written), basename(other)].sort());
    } finally {
      fs.writeFileSync = realWrite;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  // R30-04: a half-written or empty leftover under the final name is replaced, not reused.
  it('R30-04: an existing response file is reused only when complete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-rsp-'));
    try {
      const first = responseFile(['A=1'], dir);
      writeFileSync(first, ''); // a leftover truncated to nothing
      assert.equal(responseFile(['A=1'], dir), first);
      assert.equal(readFileSync(first, 'utf8'), '\uFEFF-p:A="1"\r\n');
      assert.deepEqual(readdirSync(dir), [basename(first)], 'no temp files left behind');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('properties land as /p: on build and -p: on eval, in order (build + eval agree)', () => {
    const props = ['SolutionDir=C:\\src\\demo\\', 'SolutionName=demo', 'Flavor=3'];
    assert.deepEqual(msbuildBuildArgs('app\\app.vcxproj', 'Debug', 'x64', props), [
      'app\\app.vcxproj',
      '/p:Configuration=Debug',
      '/p:Platform=x64',
      '/p:SolutionDir=C:\\src\\demo\\',
      '/p:SolutionName=demo',
      '/p:Flavor=3',
      '/m',
      '/nologo',
    ]);
    assert.deepEqual(targetPathArgs('app\\app.vcxproj', 'Debug', 'x64', props).slice(4), [
      '-p:SolutionDir=C:\\src\\demo\\',
      '-p:SolutionName=demo',
      '-p:Flavor=3',
    ]);
  });
  it('a solution member target goes in as /t: (ADR-026)', () => {
    assert.deepEqual(msbuildBuildArgs('C:\\s\\demo.sln', 'Debug', 'x86', ['Flavor=3'], 'Libs\\My_Lib:Clean'), [
      'C:\\s\\demo.sln',
      '/p:Configuration=Debug',
      '/p:Platform=x86',
      '/p:Flavor=3',
      '/t:Libs\\My_Lib:Clean',
      '/m',
      '/nologo',
    ]);
  });
  it('user MSBuild properties: blanks dropped, a pasted /p: prefix stripped', () => {
    assert.deepEqual(userMsbuildProperties([' A=1 ', '', '/p:B=2', '-P:C=3', '/property:D=4', '   ']), [
      'A=1',
      'B=2',
      'C=3',
      'D=4',
    ]);
    assert.deepEqual(userMsbuildProperties(undefined), []);
    assert.deepEqual(userMsbuildProperties('A=1'), []); // not a list → ignored
  });
});

describe('output parsing', () => {
  it('parseTargetPathOutput trims and maps empty to undefined', () => {
    assert.equal(parseTargetPathOutput('C:\\out\\x64\\Debug\\app.exe\r\n'), 'C:\\out\\x64\\Debug\\app.exe');
    assert.equal(parseTargetPathOutput('  \r\n'), undefined);
  });
  it('parseMsbuildVersion takes the last non-empty line', () => {
    assert.equal(parseMsbuildVersion('MSBuild version 17.14.10+8b8e13593 for .NET Framework\r\n17.14.10.28307\r\n'), '17.14.10.28307');
  });
});

describe('VsBridge (exec-injected)', () => {
  const exeAt = (msbuildPath: string, targetPath: string): VsExec => async (command, args) => {
    if (command.endsWith('vswhere.exe')) {
      return { stdout: `${msbuildPath}\r\n`, stderr: '', exitCode: 0 };
    }
    if (args.includes('-version')) {
      return { stdout: 'MSBuild version 17.14\r\n17.14.10\r\n', stderr: '', exitCode: 0 };
    }
    if (args.some((a) => a.startsWith('-getProperty'))) {
      return { stdout: `${targetPath}\r\n`, stderr: '', exitCode: 0 };
    }
    return { stdout: '', stderr: '', exitCode: 0 };
  };

  it('locates MSBuild via vswhere and caches TargetPath evals for the sync peek', async () => {
    const bridge = new VsBridge(exeAt('C:\\VS\\MSBuild\\Bin\\MSBuild.exe', 'C:\\out\\app.exe'), 'C:\\Installer\\vswhere.exe');
    const status = await bridge.checkToolchain();
    assert.equal(status.ok, true);
    assert.equal(status.msbuild, 'C:\\VS\\MSBuild\\Bin\\MSBuild.exe');
    assert.equal(status.version, '17.14.10');
    assert.equal(await bridge.evalTargetPath('C:\\src\\app.vcxproj', 'Debug', 'x64'), 'C:\\out\\app.exe');
    assert.equal(bridge.peekTargetPath('C:\\src\\app.vcxproj', 'Debug', 'x64'), 'C:\\out\\app.exe');
    assert.equal(bridge.peekTargetPath('C:\\src\\app.vcxproj', 'Release', 'x64'), undefined);
    // Different properties are a different evaluation (they can move OutDir) — not a cache hit.
    assert.equal(bridge.peekTargetPath('C:\\src\\app.vcxproj', 'Debug', 'x64', ['SolutionName=demo']), undefined);
  });

  it('falls back to PATH msbuild when vswhere is absent, and reports absent when neither works', async () => {
    const pathOnly: VsExec = async (command, args) => {
      if (command.endsWith('vswhere.exe')) {
        throw new Error('spawn ENOENT');
      }
      if (command === 'msbuild' && args.includes('-version')) {
        return { stdout: '17.10.0\r\n', stderr: '', exitCode: 0 };
      }
      return { stdout: '', stderr: '', exitCode: 1 };
    };
    const bridge = new VsBridge(pathOnly, 'C:\\Installer\\vswhere.exe');
    const status = await bridge.checkToolchain();
    assert.equal(status.ok, true);
    assert.equal(status.msbuild, 'msbuild');

    const none: VsExec = async () => {
      throw new Error('spawn ENOENT');
    };
    const absent = new VsBridge(none, 'C:\\Installer\\vswhere.exe');
    assert.equal((await absent.checkToolchain()).ok, false);
    await assert.rejects(() => absent.evalTargetPath('a.vcxproj', 'Debug', 'x64'), /MSBuild was not found/);
  });

  it('surfaces a guidance error when the TargetPath evaluation fails (older MSBuild)', async () => {
    const evalFails: VsExec = async (command, args) => {
      if (command.endsWith('vswhere.exe')) {
        return { stdout: 'C:\\VS\\MSBuild.exe\r\n', stderr: '', exitCode: 0 };
      }
      if (args.some((a) => a.startsWith('-getProperty'))) {
        return { stdout: '', stderr: 'MSBUILD : error MSB1001: Unknown switch.', exitCode: 1 };
      }
      return { stdout: '17.0\r\n', stderr: '', exitCode: 0 };
    };
    const bridge = new VsBridge(evalFails, 'C:\\Installer\\vswhere.exe');
    await assert.rejects(() => bridge.evalTargetPath('a.vcxproj', 'Debug', 'x64'), /17\.8\+/);
  });

  // On VS 2022's MSBuild 17 the console carries the answer in the OEM code page: a Hangul
  // path came back as `??` on an English Windows (CI runner). The answer is read from the
  // UTF-8 result file instead, and the file is removed after.
  it('reads TargetPath from the result file, not the console, and removes the file', async () => {
    let written: string | undefined;
    const exec: VsExec = async (command, args) => {
      if (command.endsWith('vswhere.exe')) {
        return { stdout: 'C:\\VS\\MSBuild.exe\r\n', stderr: '', exitCode: 0 };
      }
      if (args.some((a) => a.startsWith('-getProperty'))) {
        const switchArg = args.find((a) => a.startsWith('-getResultOutputFile:'));
        assert.ok(switchArg, `asked for a result file: ${args.join(' ')}`);
        written = switchArg!.slice('-getResultOutputFile:'.length);
        writeFileSync(written, 'C:\\보완\\x64\\Debug\\app.exe\r\n', 'utf8');
        return { stdout: 'C:\\??\\x64\\Debug\\app.exe\r\n', stderr: '', exitCode: 0 };
      }
      return { stdout: '17.14.10\r\n', stderr: '', exitCode: 0 };
    };
    const bridge = new VsBridge(exec, 'C:\\Installer\\vswhere.exe');
    assert.equal(await bridge.evalTargetPath('C:\\보완\\app.vcxproj', 'Debug', 'x64'), 'C:\\보완\\x64\\Debug\\app.exe');
    assert.ok(written !== undefined && readdirSync(join(written, '..')).every((name) => name !== basename(written!)), 'the result file is gone');
  });

  it('asks again without the result file when MSBuild does not know the switch (before 17.10)', async () => {
    const calls: string[][] = [];
    const exec: VsExec = async (command, args) => {
      if (command.endsWith('vswhere.exe')) {
        return { stdout: 'C:\\VS\\MSBuild.exe\r\n', stderr: '', exitCode: 0 };
      }
      if (args.some((a) => a.startsWith('-getProperty'))) {
        calls.push(args);
        if (args.some((a) => a.startsWith('-getResultOutputFile:'))) {
          return { stdout: 'MSBUILD : error MSB1001: Unknown switch.\r\n', stderr: '', exitCode: 1 };
        }
        return { stdout: 'C:\\out\\app.exe\r\n', stderr: '', exitCode: 0 };
      }
      return { stdout: '17.8.3\r\n', stderr: '', exitCode: 0 };
    };
    const bridge = new VsBridge(exec, 'C:\\Installer\\vswhere.exe');
    assert.equal(await bridge.evalTargetPath('a.vcxproj', 'Debug', 'x64'), 'C:\\out\\app.exe');
    assert.equal(calls.length, 2);
    assert.ok(!calls[1].some((a) => a.startsWith('-getResultOutputFile:')), 'the second ask is the console one');
  });

  it('invalidateCache drops the probe and eval caches', async () => {
    let probes = 0;
    const counting: VsExec = async (command, args) => {
      if (command.endsWith('vswhere.exe')) {
        probes += 1;
        return { stdout: 'C:\\VS\\MSBuild.exe\r\n', stderr: '', exitCode: 0 };
      }
      if (args.some((a) => a.startsWith('-getProperty'))) {
        return { stdout: 'C:\\out\\app.exe\r\n', stderr: '', exitCode: 0 };
      }
      return { stdout: '17.14\r\n', stderr: '', exitCode: 0 };
    };
    const bridge = new VsBridge(counting, 'C:\\Installer\\vswhere.exe');
    await bridge.checkToolchain();
    await bridge.checkToolchain();
    assert.equal(probes, 1); // cached
    await bridge.evalTargetPath('a.vcxproj', 'Debug', 'x64');
    bridge.invalidateCache();
    assert.equal(bridge.peekTargetPath('a.vcxproj', 'Debug', 'x64'), undefined);
    await bridge.checkToolchain();
    assert.equal(probes, 2); // re-probed after invalidation
  });

  // R32-03: a watcher/Rescan clearing the probe between prepareInvocation and the build task
  // left the task with a bare `msbuild`, which resolves only in a developer prompt.
  it('R32-03: the build task keeps the MSBuild found last after invalidateCache', async () => {
    const bridge = new VsBridge(exeAt('C:\\VS\\MSBuild\\Bin\\MSBuild.exe', 'C:\\out\\app.exe'), 'C:\\Installer\\vswhere.exe');
    assert.equal(bridge.peekMsbuild(), 'msbuild', 'nothing found yet');
    await bridge.checkToolchain();
    bridge.invalidateCache();
    assert.equal(bridge.peekMsbuild(), 'C:\\VS\\MSBuild\\Bin\\MSBuild.exe');
  });

  // R34-06: once a new probe finds nothing, the remembered MSBuild is no longer offered.
  it('R34-06: a probe that finds no MSBuild forgets the one found before', async () => {
    let installed = true;
    const exec: VsExec = async (command, args) => {
      if (!installed) {
        throw new Error('spawn ENOENT');
      }
      return exeAt('C:\\VS\\MSBuild.exe', 'C:\\out\\app.exe')(command, args, {});
    };
    const bridge = new VsBridge(exec, 'C:\\Installer\\vswhere.exe');
    await bridge.checkToolchain();
    bridge.invalidateCache();
    installed = false;
    assert.equal((await bridge.checkToolchain()).ok, false);
    assert.equal(bridge.peekMsbuild(), 'msbuild');
  });

  // R34-02: the same key can name a new binary after the build changed a property sheet the
  // project imports; every evaluation asks MSBuild, and the peek returns the newest answer.
  it('R34-02: evalTargetPath asks MSBuild each time, even for the same key', async () => {
    let target = 'C:\\out\\before.exe';
    let evals = 0;
    const exec: VsExec = async (command, args) => {
      if (args.some((a) => a.startsWith('-getProperty'))) {
        evals += 1;
        return { stdout: `${target}\r\n`, stderr: '', exitCode: 0 };
      }
      return exeAt('C:\\VS\\MSBuild.exe', target)(command, args, {});
    };
    const bridge = new VsBridge(exec, 'C:\\Installer\\vswhere.exe');
    assert.equal(await bridge.evalTargetPath('a.vcxproj', 'Debug', 'x64'), 'C:\\out\\before.exe');
    target = 'C:\\out\\after.exe'; // a pre-build event rewrote path.props
    assert.equal(await bridge.evalTargetPath('a.vcxproj', 'Debug', 'x64'), 'C:\\out\\after.exe');
    assert.equal(bridge.peekTargetPath('a.vcxproj', 'Debug', 'x64'), 'C:\\out\\after.exe');
    assert.equal(evals, 2);
  });
});
