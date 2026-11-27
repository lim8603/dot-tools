import { strict as assert } from 'node:assert';
import {
  cleanseName,
  findMember,
  isTargetable,
  memberAliases,
  memberConfig,
  msbuildTargetName,
  parseSolution,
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
  it('a comma survives cleansing but splits /t:, so it is not targetable', () => {
    assert.equal(isTargetable('Libs\\My_Lib'), true);
    assert.equal(isTargetable('a,b'), false);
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
