import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { AdapterRegistry } from '../../core/adapterRegistry';
import { Orchestrator } from '../../core/orchestrator';
import { StateStore } from '../../core/stateStore';
import { TaskRunner } from '../../core/taskRunner';
import type { ActionCapabilities, LanguageAdapter, ProjectInfo } from '../../core/types';
import { StatusBarController } from '../../ui/statusBar';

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

/**
 * R34-03: Stop pressed while an invocation is between its tasks — here while prepareRun looks
 * up the run path, with nothing running to terminate — said "nothing running" and the run
 * started anyway once the lookup finished. Stop now cancels the invocation at its next step.
 * A minimal adapter whose prepareRun / prepareInvocation wait on a gate the test opens.
 */
describe('Stop between the steps of an invocation (R34-03)', function () {
  this.timeout(60000);
  let registry: AdapterRegistry;
  let store: StateStore;
  const calls: string[] = [];
  let gate: { open: () => void; waiting: boolean } = { open: () => {}, waiting: false };
  let gated: 'prepareInvocation' | 'prepareRun' = 'prepareRun';

  const wait = (step: string): Promise<void> => {
    calls.push(step);
    if (step !== gated) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      gate = { open: resolve, waiting: true };
    });
  };
  const until = async (done: () => boolean): Promise<void> => {
    const end = Date.now() + 10000;
    while (!done()) {
      assert.ok(Date.now() < end, `timed out; calls: ${calls.join(', ')}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  before(async () => {
    const folder = vscode.workspace.workspaceFolders![0];
    const project: ProjectInfo = {
      id: 'fake:svc',
      name: 'svc',
      adapterId: 'fake',
      manifestPath: join(folder.uri.fsPath, 'Cargo.toml'),
      workspaceFolder: folder,
    };
    const task = (what: string): vscode.Task => {
      calls.push(what);
      return new vscode.Task(
        { type: 'devswitcher-test', what, projectId: project.id },
        folder,
        `svc ${what}`,
        'test',
        new vscode.ProcessExecution('node', ['-e', '0']),
      );
    };
    const fake: LanguageAdapter = {
      id: 'fake',
      displayName: 'Fake',
      actions: { build: true, runRequiresBuild: true } as ActionCapabilities,
      chips: [],
      manifestGlobs: ['**/Cargo.toml'],
      requiredExtensions: [],
      canCreateProject: false,
      optionCatalog: [],
      configCategories: [],
      listProjects: async () => [project],
      prepareInvocation: () => wait('prepareInvocation'),
      prepareRun: () => wait('prepareRun'),
      createBuildTask: () => task('build'),
      createRunTask: () => task('run'),
      createDebugConfig: async () => ({ type: 'node', request: 'launch', name: 'Debug svc', program: 'x' }),
      resolveExecutable: async () => 'x',
      createProject: () => ({ kind: 'files', files: [] }),
      invalidateCache: () => {},
      collectDiagnostics: async () => [],
    };
    registry = new AdapterRegistry([fake]);
    await registry.scan();
    store = new StateStore(new MemoryMemento());
    await store.setActiveProject('fake:svc');
  });

  for (const step of ['prepareRun', 'prepareInvocation'] as const) {
    it(`Stop while ${step} waits: the run never starts`, async () => {
      calls.length = 0;
      gated = step;
      gate = { open: () => {}, waiting: false };
      const orchestrator = new Orchestrator(registry, store, new StatusBarController(), new TaskRunner());
      const run = orchestrator.run();
      await until(() => gate.waiting);
      await orchestrator.stop();
      gate.open();
      await run;
      assert.ok(!calls.includes('run'), `calls: ${calls.join(', ')}`);
      if (step === 'prepareInvocation') {
        assert.ok(!calls.includes('build'), `nothing built after a stop while preparing: ${calls.join(', ')}`);
      }
    });
  }

  it('without a Stop the same flow runs (the gate itself is not what stops it)', async () => {
    calls.length = 0;
    gated = 'prepareRun';
    gate = { open: () => {}, waiting: false };
    const orchestrator = new Orchestrator(registry, store, new StatusBarController(), new TaskRunner());
    const run = orchestrator.run();
    await until(() => gate.waiting);
    gate.open();
    await run;
    assert.deepEqual(calls, ['prepareInvocation', 'build', 'prepareRun', 'run']);
  });
});
