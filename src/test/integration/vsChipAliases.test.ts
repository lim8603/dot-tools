import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { vsAdapter } from '../../adapters/vs/vsAdapter';
import { StateStore } from '../../core/stateStore';
import { PERSISTED_STATE_KEY, type PersistedState, type ProjectInfo } from '../../core/types';

/** In-memory workspaceState stand-in: what StateStore persists is readable afterwards. */
class MemoryMemento implements vscode.Memento {
  private readonly data = new Map<string, unknown>();
  keys(): readonly string[] {
    return [...this.data.keys()];
  }
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.data.has(key) ? (this.data.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

const APP = '{C4000000-0000-0000-0000-000000000001}';

// Solution configuration "Dev|x86" builds the project as "Debug|Win32": both names differ.
const SLN = [
  'Microsoft Visual Studio Solution File, Format Version 12.00',
  `Project("{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}") = "app", "app\\app.vcxproj", "${APP}"`,
  'EndProject',
  'Global',
  '\tGlobalSection(SolutionConfigurationPlatforms) = preSolution',
  '\t\tDev|x64 = Dev|x64',
  '\t\tDev|x86 = Dev|x86',
  '\tEndGlobalSection',
  '\tGlobalSection(ProjectConfigurationPlatforms) = postSolution',
  `\t\t${APP}.Dev|x64.ActiveCfg = Debug|x64`,
  `\t\t${APP}.Dev|x64.Build.0 = Debug|x64`,
  `\t\t${APP}.Dev|x86.ActiveCfg = Debug|Win32`,
  `\t\t${APP}.Dev|x86.Build.0 = Debug|Win32`,
  '\tEndGlobalSection',
  'EndGlobal',
  '',
].join('\r\n');

/**
 * ADR-026 / TASK-076 — a VS member's chips switched from the project's names (Debug, Win32)
 * to the solution's (Dev, x86). A selection stored by 1.4.0 must move to the new names, not
 * be dropped to the default, and the overlay keyed by the old profile must come along.
 * The aliases come from the real adapter; collected the way Orchestrator.gatherValidItems does.
 */
describe('VS member selections move to the solution names (ADR-026, TASK-076)', () => {
  let dir: string;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'ds-vs-alias-'));
    mkdirSync(join(dir, 'app'));
    writeFileSync(join(dir, 'w.sln'), SLN);
    writeFileSync(join(dir, 'app', 'app.vcxproj'), '<Project />');
  });

  after(() => {
    vsAdapter.invalidateCache?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('renames Debug → Dev and Win32 → x86, carrying the Debug overlay to Dev', async () => {
    const folder: vscode.WorkspaceFolder = { uri: vscode.Uri.file(dir), name: 'w', index: 0 };
    const project: ProjectInfo = {
      id: 'vs:app/app.vcxproj',
      name: 'app',
      adapterId: 'vs',
      manifestPath: join(dir, 'app', 'app.vcxproj'),
      workspaceFolder: folder,
      parentId: 'vs:w.sln',
    };
    const memento = new MemoryMemento();
    const saved: PersistedState = {
      activeProjectId: project.id,
      selections: { [project.id]: { profile: 'Debug', architecture: 'Win32' } },
      invocation: { [project.id]: { Debug: { compiler: { msbuildProperties: ['A=1'] } } } },
      groups: [],
    };
    await memento.update(PERSISTED_STATE_KEY, saved);
    const store = new StateStore(memento);

    const valid: Record<string, string[]> = {};
    const aliases: Record<string, Record<string, string>> = {};
    for (const chip of vsAdapter.chips) {
      const items = await chip.listItems(project, { probe: false });
      valid[chip.id] = items.map((i) => i.id);
      for (const item of items) {
        for (const alias of item.aliases ?? []) {
          (aliases[chip.id] ??= {})[alias] = item.id;
        }
      }
    }
    assert.deepEqual(valid, { profile: ['Dev'], architecture: ['x64', 'x86'] });

    const removed = await store.reconcile([project.id], { [project.id]: valid }, { [project.id]: aliases });

    assert.deepEqual(removed, [], 'nothing reset to the default');
    assert.equal(store.getValue(project.id, 'profile'), 'Dev');
    assert.equal(store.getValue(project.id, 'architecture'), 'x86');
    assert.deepEqual(store.getInvocation(project.id, 'Dev').compiler, { msbuildProperties: ['A=1'] });
    assert.deepEqual(store.getInvocation(project.id, 'Debug'), {}, 'the old profile key is gone');
  });
});
