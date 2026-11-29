import { strict as assert } from 'node:assert';
import {
  SolutionMember,
  cleanseName,
  defaultPair,
  findMember,
  findPair,
  memberAliases,
  memberConfig,
  msbuildTargetName,
  normalizeMemberPath,
  parseSolution,
  solutionConfigurationContents,
  solutionTarget,
} from '../../adapters/vs/vsSolution';

// Every expectation below was measured against MSBuild 18 (VS 2026) on 2026-11-27 by
// emitting the solution metaproj (MSBuildEmitSolution=1) — ADR-026 / TASK-074.

const VC = '{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}';
const FOLDER = '{2150E333-8FDC-42A3-9474-1A3956D46DE8}';

const SLN = [
  'Microsoft Visual Studio Solution File, Format Version 12.00',
  `Project("${VC}") = "app", "app\\app.vcxproj", "{A0000000-0000-0000-0000-000000000001}"`,
  'EndProject',
  `Project("${VC}") = "My.Lib", "libs\\My.Lib\\My.Lib.vcxproj", "{A0000000-0000-0000-0000-000000000002}"`,
  'EndProject',
  `Project("${VC}") = "Core", "libs\\core\\Core.vcxproj", "{A0000000-0000-0000-0000-000000000003}"`,
  'EndProject',
  `Project("${VC}") = "Foo Bar(x)", "foo\\Foo Bar(x).vcxproj", "{A0000000-0000-0000-0000-000000000004}"`,
  'EndProject',
  `Project("${VC}") = "app", "tools\\app\\app.vcxproj", "{A0000000-0000-0000-0000-000000000005}"`,
  'EndProject',
  `Project("${FOLDER}") = "Libs", "Libs", "{F0000000-0000-0000-0000-000000000001}"`,
  'EndProject',
  `Project("${FOLDER}") = "Inner", "Inner", "{F0000000-0000-0000-0000-000000000002}"`,
  'EndProject',
  `Project("${FOLDER}") = "Tools", "Tools", "{F0000000-0000-0000-0000-000000000003}"`,
  'EndProject',
  'Global',
  '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
  '\t\tDebug|x64 = Debug|x64',
  '\t\tDebug|x86 = Debug|x86',
  '\t\tRelease|x64 = Release|x64',
  '\tEndGlobalSection',
  '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Debug|x64.ActiveCfg = Debug|x64',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Debug|x64.Build.0 = Debug|x64',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Debug|x86.ActiveCfg = Debug|Win32',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Debug|x86.Build.0 = Debug|Win32',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Release|x64.ActiveCfg = Release|x64',
  '\t\t{A0000000-0000-0000-0000-000000000001}.Release|x64.Build.0 = Release|x64',
  '\t\t{a0000000-0000-0000-0000-000000000002}.Debug|x64.ActiveCfg = Debug|x64',
  '\t\t{a0000000-0000-0000-0000-000000000002}.Release|x64.ActiveCfg = Release|x64',
  '\tEndGlobalSection',
  '\tGlobalSection(NestedProjects) = preSolution',
  '\t\t{A0000000-0000-0000-0000-000000000002} = {F0000000-0000-0000-0000-000000000001}',
  '\t\t{A0000000-0000-0000-0000-000000000003} = {F0000000-0000-0000-0000-000000000002}',
  '\t\t{A0000000-0000-0000-0000-000000000005} = {F0000000-0000-0000-0000-000000000003}',
  '\t\t{F0000000-0000-0000-0000-000000000002} = {F0000000-0000-0000-0000-000000000001}',
  '\tEndGlobalSection',
  'EndGlobal',
  '',
].join('\r\n');

describe('vsSolution — target names (measured metaproj, ADR-026)', () => {
  it('cleanses % $ @ ; . ( ) \' and keeps every other character', () => {
    assert.equal(cleanseName("q'r@s$t%u;v,w+x#y!z[1]{2}~&3"), 'q_r_s_t_u_v,w+x#y!z[1]{2}~&3');
    assert.equal(cleanseName('Foo Bar(x)'), 'Foo Bar_x_');
  });
  it('prefixes the cleansed solution-folder chain with backslashes', () => {
    assert.equal(msbuildTargetName(['Libs', 'Inner'], 'Core'), 'Libs\\Inner\\Core');
    assert.equal(msbuildTargetName(['Ext.Libs (v2)'], 'Core'), 'Ext_Libs _v2_\\Core');
  });
  const member = (target: string): SolutionMember => ({
    path: 'x/x.vcxproj',
    target,
    dependencies: [],
    mapping: { kind: 'table', entries: {} },
  });
  it('a comma survives cleansing but splits /t:, so it is not targetable', () => {
    assert.equal(solutionTarget(member('Libs\\My_Lib'), 'build'), 'Libs\\My_Lib');
    assert.equal(solutionTarget(member('Libs\\My_Lib'), 'clean'), 'Libs\\My_Lib:Clean');
    assert.equal(solutionTarget(member('a,b'), 'build'), undefined);
    assert.equal(solutionTarget(member('a,b'), 'clean'), undefined);
  });
  // R26-01 (measured 2026-11-28, .sln and .slnx alike): Build/Clean/Rebuild/Publish in any
  // case become `Solution:<name>`; inside a solution folder the unique name differs, so no.
  it('the four reserved names get Solution: in front, any case, only as the whole name', () => {
    assert.equal(msbuildTargetName([], 'Clean'), 'Solution:Clean');
    assert.equal(msbuildTargetName([], 'clean'), 'Solution:clean');
    assert.equal(msbuildTargetName([], 'BUILD'), 'Solution:BUILD');
    assert.equal(msbuildTargetName([], 'Rebuild'), 'Solution:Rebuild');
    assert.equal(msbuildTargetName([], 'Publish'), 'Solution:Publish');
    assert.equal(msbuildTargetName(['Libs'], 'Build'), 'Libs\\Build');
    assert.equal(msbuildTargetName([], 'Build.x'), 'Build_x');
    assert.equal(msbuildTargetName([], 'Clean2'), 'Clean2');
    assert.equal(solutionTarget(member('Solution:Clean'), 'build'), 'Solution:Clean');
    assert.equal(solutionTarget(member('Solution:Clean'), 'clean'), 'Solution:Clean:Clean');
  });
  it('a name the metaproj already uses for its own target has no build target (clean still works)', () => {
    for (const name of ['Restore', 'restore', 'ValidateProjects', 'GetSolutionConfigurationContents', '_GenerateRestoreGraph']) {
      assert.equal(solutionTarget(member(name), 'build'), undefined, name);
      assert.equal(solutionTarget(member(name), 'clean'), `${name}:Clean`, name);
    }
    assert.equal(solutionTarget(member('Libs\\Restore'), 'build'), 'Libs\\Restore');
  });
  it('R28-03: any other _-prefixed name is an ordinary solution target', () => {
    assert.equal(solutionTarget(member('_ReviewApp'), 'build'), '_ReviewApp');
    assert.equal(solutionTarget(member('_internal'), 'build'), '_internal');
  });
});

describe('vsSolution — .sln', () => {
  const model = parseSolution(SLN, 'sln');

  it('lists the solution configurations and platforms', () => {
    assert.deepEqual(model.configurations, ['Debug', 'Release']);
    assert.deepEqual(model.platforms, ['x64', 'x86']);
  });
  it('names every project the way the metaproj does (nesting, same names apart)', () => {
    assert.deepEqual(
      model.members.map((m) => [m.path, m.target]),
      [
        ['app/app.vcxproj', 'app'],
        ['libs/My.Lib/My.Lib.vcxproj', 'Libs\\My_Lib'],
        ['libs/core/Core.vcxproj', 'Libs\\Inner\\Core'],
        ['foo/Foo Bar(x).vcxproj', 'Foo Bar_x_'],
        ['tools/app/app.vcxproj', 'Tools\\app'],
      ],
    );
  });
  it('finds a member by solution-relative path, any separator or case', () => {
    assert.equal(findMember(model, 'LIBS\\my.lib\\My.Lib.vcxproj')?.target, 'Libs\\My_Lib');
    assert.equal(findMember(model, 'nope/x.vcxproj'), undefined);
  });
  it('maps a solution configuration through the ActiveCfg / Build.0 table', () => {
    const app = findMember(model, 'app/app.vcxproj')!;
    assert.deepEqual(memberConfig(app, 'Debug', 'x86'), { configuration: 'Debug', platform: 'Win32', build: true });
    const lib = findMember(model, 'libs/My.Lib/My.Lib.vcxproj')!; // lower-case GUIDs in the table
    assert.deepEqual(memberConfig(lib, 'Release', 'x64'), { configuration: 'Release', platform: 'x64', build: false });
    assert.equal(memberConfig(lib, 'Debug', 'x86'), undefined, 'no ActiveCfg = not part of that configuration');
  });
  it('aliases a former project platform to the one solution platform it comes from', () => {
    const app = findMember(model, 'app/app.vcxproj')!;
    assert.deepEqual(memberAliases(model, app), { configurations: {}, platforms: { x86: ['Win32'] } });
  });
});

describe('vsSolution — .slnx', () => {
  it('reads folders, DisplayName and MSBuild\'s defaults when nothing is declared', () => {
    const model = parseSolution(
      [
        '<Solution>',
        '  <Folder Name="/Libs/Inner/">',
        '    <Project Path="libs\\core\\Core.vcxproj" />',
        '  </Folder>',
        '  <Project Path="app/app.vcxproj" DisplayName="Shown.Name" />',
        '  <Project Path="foo/Foo Bar(x).vcxproj" />',
        '</Solution>',
      ].join('\r\n'),
      'slnx',
    );
    assert.deepEqual(model.configurations, ['Debug', 'Release']);
    assert.deepEqual(model.platforms, ['Any CPU']);
    assert.deepEqual(
      model.members.map((m) => [m.path, m.target]),
      [
        ['libs/core/Core.vcxproj', 'Libs\\Inner\\Core'],
        ['app/app.vcxproj', 'Shown_Name'],
        ['foo/Foo Bar(x).vcxproj', 'Foo Bar_x_'],
      ],
    );
    // .vcxproj defaults: Any CPU → x64, x86 → Win32, the build type keeps its name.
    const core = model.members[0];
    assert.deepEqual(memberConfig(core, 'Debug', 'Any CPU'), { configuration: 'Debug', platform: 'x64', build: true });
    assert.deepEqual(memberConfig(core, 'Release', 'x86'), { configuration: 'Release', platform: 'Win32', build: true });
  });

  const slnx = (rules: string): ReturnType<typeof parseSolution> =>
    parseSolution(
      [
        '<Solution>',
        '  <Configurations>',
        '    <BuildType Name="Debug" />',
        '    <BuildType Name="Release" />',
        '    <Platform Name="x64" />',
        '    <Platform Name="x86" />',
        '  </Configurations>',
        '  <Project Path="app/app.vcxproj">',
        rules,
        '  </Project>',
        '</Solution>',
      ].join('\r\n'),
      'slnx',
    );

  it('applies explicit BuildType / Platform / Build rules with wildcards', () => {
    const model = slnx(
      '<Platform Solution="*|x86" Project="x64" /><BuildType Solution="Release|*" Project="Debug" /><Build Solution="Debug|x64" Project="false" />',
    );
    assert.deepEqual(model.configurations, ['Debug', 'Release']);
    assert.deepEqual(model.platforms, ['x64', 'x86']);
    const app = model.members[0];
    assert.deepEqual(memberConfig(app, 'Debug', 'x64'), { configuration: 'Debug', platform: 'x64', build: false });
    assert.deepEqual(memberConfig(app, 'Debug', 'x86'), { configuration: 'Debug', platform: 'x64', build: true });
    assert.deepEqual(memberConfig(app, 'Release', 'x86'), { configuration: 'Debug', platform: 'x64', build: true });
  });
  it('the more specific rule wins whatever the order', () => {
    for (const rules of [
      '<Platform Solution="Debug|x86" Project="Win32" /><Platform Solution="*|*" Project="x64" />',
      '<Platform Solution="*|*" Project="x64" /><Platform Solution="Debug|x86" Project="Win32" />',
    ]) {
      const app = slnx(rules).members[0];
      assert.equal(memberConfig(app, 'Debug', 'x86')?.platform, 'Win32');
      assert.equal(memberConfig(app, 'Debug', 'x64')?.platform, 'x64');
    }
    const both = slnx('<Build Solution="*|*" Project="false" /><Build Solution="Debug|x86" Project="true" />').members[0];
    assert.equal(memberConfig(both, 'Debug', 'x64')?.build, false);
    assert.equal(memberConfig(both, 'Debug', 'x86')?.build, true);
  });
  it('on a tie a configuration rule beats a platform rule; no Solution = every configuration', () => {
    for (const rules of [
      '<Platform Solution="Debug|*" Project="x64" /><Platform Solution="*|x86" Project="ARM64" />',
      '<Platform Solution="*|x86" Project="ARM64" /><Platform Solution="Debug|*" Project="x64" />',
    ]) {
      assert.equal(memberConfig(slnx(rules).members[0], 'Debug', 'x86')?.platform, 'x64');
    }
    const all = slnx('<Platform Project="ARM64" />').members[0];
    assert.equal(memberConfig(all, 'Debug', 'x64')?.platform, 'ARM64');
    assert.equal(memberConfig(all, 'Release', 'x86')?.platform, 'ARM64');
  });
  it('no alias when several solution names map to the same project name', () => {
    const model = slnx('<Platform Project="ARM64" />');
    assert.deepEqual(memberAliases(model, model.members[0]).platforms, {});
  });
});

// Review findings of session #026 (R26-*), each measured on MSBuild 18.12 on 2026-11-28.
describe('vsSolution — review regressions (session #026)', () => {
  it('R26-03: a commented-out element and single-quoted attributes read as MSBuild reads them', () => {
    const model = parseSolution(
      [
        '<Solution>',
        '  <!-- <Folder Name="/Ghost/"> -->',
        "  <Project Path='app/app.vcxproj'>",
        "    <Build Solution='Debug|x64' Project='false' />",
        '  </Project>',
        '  <!-- <Project Path="old/old.vcxproj" /> -->',
        '  <Project DisplayName="Lib" Path="lib/lib.vcxproj"/>',
        '</Solution>',
      ].join('\r\n'),
      'slnx',
    );
    assert.deepEqual(
      model.members.map((m) => [m.path, m.target]),
      [
        ['app/app.vcxproj', 'app'],
        ['lib/lib.vcxproj', 'Lib'],
      ],
    );
    assert.equal(memberConfig(model.members[0], 'Debug', 'x64')?.build, false);
  });
  it('R30-07: entities and character references decode once, as an XML reader does', () => {
    const model = parseSolution(
      '<Solution><Project Path="foo&#38;amp;.vcxproj" /><Project Path="a&amp;lt;b&#x41;&#66;&quot;.vcxproj" /></Solution>',
      'slnx',
    );
    assert.deepEqual(model.members.map((m) => m.path), ['foo&amp;.vcxproj', 'a&lt;bAB".vcxproj']);
  });
  // R32-04: String.fromCodePoint threw RangeError past U+10FFFF, and one bad .slnx emptied
  // the whole VS scan. A reference to no XML character stays as written, like `&#xZZ;`.
  it('R32-04: a character reference to no XML character is left as written, never thrown', () => {
    const refs = ['&#x110000;', '&#99999999999;', '&#0;', '&#xD800;', '&#xFFFE;', '&#xZZ;'];
    const model = parseSolution(`<Solution>${refs.map((r) => `<Project Path="a${r}.vcxproj" />`).join('')}</Solution>`, 'slnx');
    assert.deepEqual(model.members.map((m) => m.path), refs.map((r) => `a${r}.vcxproj`));
    // The edges of the valid ranges still decode.
    const edges = parseSolution('<Solution><Project Path="&#x9;&#x10FFFF;&#xE000;.vcxproj" /></Solution>', 'slnx');
    assert.equal(edges.members[0].path, '\t\u{10FFFF}.vcxproj');
  });
  it('R28-04: an attribute name inside another attribute\'s value is not an attribute', () => {
    const model = parseSolution(
      [
        '<Solution>',
        `  <Project DisplayName="My Path='ghost.vcxproj'" Path="app.vcxproj" />`,
        `  <Project DisplayName='Other Path="ghost2.vcxproj"' Path='lib.vcxproj' />`,
        '  <Project Id="x" Path = "spaced.vcxproj"/>',
        '</Solution>',
      ].join('\r\n'),
      'slnx',
    );
    assert.deepEqual(
      model.members.map((m) => [m.path, m.target]),
      [
        ['app.vcxproj', 'My Path=_ghost_vcxproj_'],
        ['lib.vcxproj', 'Other Path="ghost2_vcxproj"'],
        ['spaced.vcxproj', 'spaced'],
      ],
    );
  });
  it('R26-07: ./ and inner .. resolve the same for classification and lookup; a leading .. stays', () => {
    const model = parseSolution('<Solution><Project Path="./app/./x/../app.vcxproj" /><Project Path="..\\up\\up.vcxproj" /></Solution>', 'slnx');
    assert.deepEqual(model.members.map((m) => m.path), ['app/app.vcxproj', '../up/up.vcxproj']);
    assert.equal(findMember(model, 'app\\app.vcxproj')?.target, 'app');
    assert.equal(findMember(model, '..\\up\\up.vcxproj')?.target, 'up');
    assert.equal(normalizeMemberPath('../../a/./b/../c'), '../../a/c');
  });
  it('R26-08: .slnx rules and .sln tables match solution configuration names ignoring case', () => {
    const slnx = parseSolution(
      '<Solution><Configurations><BuildType Name="Debug" /><Platform Name="x64" /></Configurations>' +
        '<Project Path="app/app.vcxproj"><BuildType Solution="dEbUg|X64" Project="Retail" /></Project></Solution>',
      'slnx',
    );
    assert.deepEqual(memberConfig(slnx.members[0], 'Debug', 'x64'), { configuration: 'Retail', platform: 'x64', build: true });
    const sln = parseSolution(SLN, 'sln');
    assert.equal(memberConfig(findMember(sln, 'app/app.vcxproj')!, 'debug', 'X86')?.platform, 'Win32');
    assert.equal(findPair(sln, 'debug', 'X86'), 'Debug|x86');
  });
  it('R26-05: defaults name a combination the solution has', () => {
    const only = (pairs: string[]): Parameters<typeof defaultPair>[0] => ({
      pairs,
      configurations: [...new Set(pairs.map((p) => p.split('|')[0]))],
      platforms: [...new Set(pairs.map((p) => p.split('|')[1]))],
    });
    assert.deepEqual(defaultPair(only(['Debug|x86', 'Release|x64'])), { configuration: 'Debug', platform: 'x86' });
    assert.deepEqual(defaultPair(only(['Debug|x86', 'Release|x64']), { configuration: 'Release' }), { configuration: 'Release', platform: 'x64' });
    // R28-08: a stored platform constrains the configuration the same way.
    assert.deepEqual(defaultPair(only(['Debug|x86', 'Release|x64']), { platform: 'x64' }), { configuration: 'Release', platform: 'x64' });
    assert.deepEqual(defaultPair(only(['Debug|x86', 'Release|x64']), { platform: 'X86' }), { configuration: 'Debug', platform: 'X86' });
    assert.equal(defaultPair(only(['Debug|x86']), { platform: 'ARM64' }).configuration, 'Debug', 'unknown platform → any pair');
    assert.deepEqual(defaultPair(only(['Debug|x86', 'Debug|x64'])), { configuration: 'Debug', platform: 'x64' });
    assert.deepEqual(defaultPair(only(['Ship|ARM64', 'Ship|x64'])), { configuration: 'Ship', platform: 'x64' });
    const sln = parseSolution(SLN, 'sln');
    assert.deepEqual(sln.pairs, ['Debug|x64', 'Debug|x86', 'Release|x64']);
    const slnx = parseSolution(
      '<Solution><Configurations><BuildType Name="A" /><BuildType Name="B" /><Platform Name="x86" /></Configurations></Solution>',
      'slnx',
    );
    assert.deepEqual(slnx.pairs, ['A|x86', 'B|x86']);
  });
  it('R26-02: CurrentSolutionConfigurationContents in the shape MSBuild generates', () => {
    // The measured solution: app depends on lib (ProjectDependencies); Release|x64 maps all
    // three to Retail|x64. Expected = MSBuild 18's own GetSolutionConfigurationContents
    // output for that file, with the temp path replaced by C:\s.
    const g = (n: number): string => `{A0000000-0000-0000-0000-00000000000${n}}`;
    const sln = parseSolution(
      [
        `Project("${VC}") = "app", "app\\app.vcxproj", "${g(1)}"`,
        '\tProjectSection(ProjectDependencies) = postProject',
        `\t\t${g(3)} = ${g(3)}`,
        '\tEndProjectSection',
        'EndProject',
        `Project("${VC}") = "Clean", "Clean\\Clean.vcxproj", "${g(2)}"`,
        'EndProject',
        `Project("${VC}") = "lib", "lib\\lib.vcxproj", "${g(3)}"`,
        'EndProject',
        'Global',
        '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
        '\t\tRelease|x64 = Release|x64',
        '\tEndGlobalSection',
        '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
        ...[1, 2, 3].flatMap((n) => [`\t\t${g(n)}.Release|x64.ActiveCfg = Retail|x64`, `\t\t${g(n)}.Release|x64.Build.0 = Retail|x64`]),
        '\tEndGlobalSection',
        'EndGlobal',
      ].join('\r\n'),
      'sln',
    );
    const abs = (p: string): string => `C:\\s\\${p.replace(/\//g, '\\')}`;
    assert.equal(
      solutionConfigurationContents(sln, 'Release', 'x64', abs),
      [
        '<SolutionConfiguration>',
        `  <ProjectConfiguration Project="${g(1)}" AbsolutePath="C:\\s\\app\\app.vcxproj" BuildProjectInSolution="True">Retail|x64<ProjectDependency Project="${g(3)}" /></ProjectConfiguration>`,
        `  <ProjectConfiguration Project="${g(2)}" AbsolutePath="C:\\s\\Clean\\Clean.vcxproj" BuildProjectInSolution="True">Retail|x64</ProjectConfiguration>`,
        `  <ProjectConfiguration Project="${g(3)}" AbsolutePath="C:\\s\\lib\\lib.vcxproj" BuildProjectInSolution="True">Retail|x64</ProjectConfiguration>`,
        '</SolutionConfiguration>',
      ].join('\r\n'),
    );
    assert.equal(sln.members[1].target, 'Solution:Clean');
    assert.equal(solutionConfigurationContents(sln, 'Debug', 'x64', abs), '<SolutionConfiguration />');
  });
  it('R26-02: a .slnx without Ids gets consistent stand-in GUIDs; an unchecked member says False', () => {
    const slnx = parseSolution(
      '<Solution><Configurations><BuildType Name="Release" /><Platform Name="x64" /></Configurations>' +
        '<Project Path="app/app.vcxproj"><BuildDependency Project="./lib/lib.vcxproj" /></Project>' +
        '<Project Path="./lib/lib.vcxproj" Id="11111111-2222-3333-4444-555555555555"><Build Project="false" /></Project></Solution>',
      'slnx',
    );
    const xml = solutionConfigurationContents(slnx, 'Release', 'x64', (p) => `C:\\s\\${p}`);
    // lib is unchecked: listed with False, and no dependency entry (it would not build).
    assert.match(
      xml,
      /Project="\{00000000-0000-0000-0000-000000000001\}" AbsolutePath="C:\\s\\app\/app.vcxproj" BuildProjectInSolution="True">Release\|x64<\/ProjectConfiguration>/,
    );
    assert.match(xml, /Project="11111111-2222-3333-4444-555555555555" AbsolutePath="C:\\s\\lib\/lib.vcxproj" BuildProjectInSolution="False">Release\|x64</);
  });
});
