import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { AdapterRegistry } from '../../core/adapterRegistry';
import { launchDebugSession, launchTagOf } from '../../core/debugLaunch';
import { GroupOrchestrator } from '../../core/groupOrchestrator';
import { Orchestrator } from '../../core/orchestrator';
import { StateStore } from '../../core/stateStore';
import { TaskRunner } from '../../core/taskRunner';
import type { ActionCapabilities, LanguageAdapter, ProjectInfo, RunGroup } from '../../core/types';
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

type Step = 'prepareInvocation' | 'validateAction' | 'prepareRun' | 'createDebugConfig';

/**
 * R34-03 · R36-04 · R36-05: a Stop (or a run-group cancel) that lands while an invocation is
 * between its tasks — preparing, checking, looking up the run path, resolving the debugger —
 * must start nothing more. A minimal adapter whose steps can each wait on a gate the test
 * opens; every task and debugger start is recorded in `calls`.
 */
describe('Stop and cancel between the steps of an invocation (R34-03 · R36-04 · R36-05)', function () {
  this.timeout(60000);
  let registry: AdapterRegistry;
  let store: StateStore;
  let project: ProjectInfo;
  const calls: string[] = [];
  let gated: Step | undefined;
  let gate: { open: () => void; waiting: boolean } = { open: () => {}, waiting: false };

  const step = (name: Step): Promise<void> => {
    calls.push(name);
    if (name !== gated) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      gate = { open: resolve, waiting: true };
    });
  };
  let buildMs = 0; // how long a build task runs (R40-02)
  let buildExit = 0; // what a build task exits with (R70-01)
  let runMs = 0; // how long a run task runs (R40-04)
  let debugMs = 0; // how long the debuggee runs (R40-05)
  const debugMsFor = new Map<string, number>(); // per project (R44-01)
  let trees: string[] = []; // the build trees Delete Build Tree offers (R40-01)
  let taskType = 'devswitcher-test'; // a `devSwitcher.` type is what Stop ends (R62-01)
  const arm = (name: Step | undefined): void => {
    calls.length = 0;
    gated = name;
    gate = { open: () => {}, waiting: false };
    rmSync(marker, { force: true });
    buildMs = 0;
    buildExit = 0;
    runMs = 0;
    taskType = 'devswitcher-test';
    debugMs = 0;
    debugMsFor.clear();
  };
  const until = async (done: () => boolean): Promise<void> => {
    const end = Date.now() + 10000;
    while (!done()) {
      assert.ok(Date.now() < end, `timed out; calls: ${calls.join(', ')}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  let pre: ProjectInfo; // a project with two pre-build commands (R38-02)
  let post: ProjectInfo; // a project with a slow post-build command (R40-06)
  let postBuild: string[];
  let preBuild: string[];
  let events: string; // what the pre-build commands wrote
  let say: string; // node say.js <word> [ms] [exit code] — appends <word> to `events`
  const said = (): string[] => (existsSync(events) ? readFileSync(events, 'utf8').split('\n').filter(Boolean) : []);
  let marker: string; // the debuggee writes it: a debugger that started
  let debuggee: string;
  const debugged = (): boolean => existsSync(marker);
  const started = (): string[] => [...calls.filter((c) => ['build', 'run'].includes(c)), ...(debugged() ? ['debug'] : [])];

  before(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-stop-'));
    marker = join(dir, 'debugged');
    debuggee = join(dir, 'debuggee.js');
    writeFileSync(debuggee, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => {}, Number(process.argv[2] || 0));
`);
    // R38-02: two pre-build commands; the first announces itself, then takes a while.
    events = join(dir, 'events.log');
    say = join(dir, 'say.js');
    writeFileSync(
      say,
      `require('fs').appendFileSync(${JSON.stringify(events)}, process.argv[2] + '\\n'); setTimeout(() => process.exit(Number(process.argv[4] || 0)), Number(process.argv[3] || 0));\n`,
    );
    const folder = vscode.workspace.workspaceFolders![0];
    project = { id: 'fake:svc', name: 'svc', adapterId: 'fake', manifestPath: join(folder.uri.fsPath, 'Cargo.toml'), workspaceFolder: folder };
    pre = { ...project, id: 'fake:pre', name: 'pre' };
    preBuild = [`node "${say}" pre1 1500`, `node "${say}" pre2`];
    post = { ...project, id: 'fake:post', name: 'post' };
    postBuild = [`node "${say}" post1 1500`];
    const task = (what: string, of: ProjectInfo = project): vscode.Task => {
      calls.push(what);
      return new vscode.Task(
        // `member` tells the projects' tasks apart (R70-02); `projectId` stays the one project.
        { type: taskType, what, projectId: project.id, member: of.id },
        folder,
        `${of.name} ${what}`,
        'test',
        // A build can be made to take a while (R40-02). The task type is not a DevSwitcher
        // one (unless a test sets `taskType`), so Stop's scan of the running tasks leaves it
        // alone; the TaskRunner's own stop still reaches it (R62-01).
        new vscode.ProcessExecution('node', ['-e', `setTimeout(() => process.exit(${what === 'build' ? buildExit : 0}), ${what === 'build' ? buildMs : runMs})`]),
      );
    };
    const fake: LanguageAdapter = {
      id: 'fake',
      displayName: 'Fake',
      actions: { build: true, runRequiresBuild: true, clean: true } as ActionCapabilities,
      // Two build-tree directories inside the workspace folder (R40-01).
      buildTreeDirs: async () => trees.map((path) => ({ path, description: 'test tree' })),
      chips: [],
      manifestGlobs: ['**/Cargo.toml'],
      requiredExtensions: [],
      canCreateProject: false,
      optionCatalog: [],
      configCategories: [],
      listProjects: async () => [project, pre, post],
      prepareInvocation: () => step('prepareInvocation'),
      validateAction: async () => {
        await step('validateAction');
        return undefined;
      },
      prepareRun: () => step('prepareRun'),
      createBuildTask: () => task('build'),
      createRunTask: (p) => task('run', p),
      createDebugConfig: async (p) => {
        await step('createDebugConfig');
        // VS Code's built-in js-debug: a debugger that starts runs the debuggee, which
        // writes the marker.
        // Every project's session is called `Debug svc`: one name for two launches (R44-01).
        return { type: 'node', request: 'launch', name: 'Debug svc', program: debuggee, args: [String(debugMsFor.get(p.id) ?? debugMs)] };
      },
      resolveExecutable: async () => 'x',
      createProject: () => ({ kind: 'files', files: [] }),
      invalidateCache: () => {},
      collectDiagnostics: async () => [],
    };
    registry = new AdapterRegistry([fake]);
    await registry.scan();
    store = new StateStore(new MemoryMemento());
    await store.setActiveProject('fake:svc');
    await store.setInvocation('fake:pre', 'dev', { preBuild });
    await store.setInvocation('fake:post', 'dev', { postBuild });
  });

  const statusBars: StatusBarController[] = [];
  const orchestrator = (runner = new TaskRunner()): Orchestrator => {
    const statusBar = new StatusBarController();
    statusBars.push(statusBar);
    return new Orchestrator(registry, store, statusBar, runner);
  };

  afterEach(() => {
    for (const statusBar of statusBars.splice(0)) {
      statusBar.dispose();
    }
  });

  for (const name of ['prepareInvocation', 'validateAction', 'prepareRun'] as const) {
    it(`Run: Stop while ${name} waits — nothing starts after it`, async () => {
      arm(name);
      const o = orchestrator();
      const run = o.run();
      await until(() => gate.waiting);
      const before = started().length;
      await o.stop();
      gate.open();
      await run;
      assert.equal(started().length, before, `calls: ${calls.join(', ')}`);
      assert.ok(!calls.includes('run'), `calls: ${calls.join(', ')}`);
    });
  }

  it('Run: without a Stop the same flow runs (the gate is not what stops it)', async () => {
    arm('prepareRun');
    const run = orchestrator().run();
    await until(() => gate.waiting);
    gate.open();
    await run;
    assert.deepEqual(calls, ['prepareInvocation', 'validateAction', 'build', 'prepareRun', 'run']);
  });

  it('Debug: without a Stop the debugger starts (the marker check sees a real start)', async () => {
    arm(undefined);
    await orchestrator().debug();
    await until(() => debugged());
  });

  it('Debug: Stop while the debug config resolves — the debugger is not started', async () => {
    arm('createDebugConfig');
    const o = orchestrator();
    const debug = o.debug();
    await until(() => gate.waiting);
    await o.stop();
    gate.open();
    await debug;
    await new Promise((r) => setTimeout(r, 1500)); // a debuggee would have written by now
    assert.equal(debugged(), false, 'the debugger was not started');
  });

  // R36-05: two invocations of one project shared the stop flag; the first to finish cleared
  // it and the second ran. Now the second is turned away while the first is under way.
  it('R36-05: a second Run while one prepares is turned away; Stop then stops the first', async () => {
    arm('prepareRun');
    const o = orchestrator();
    const first = o.run();
    await until(() => gate.waiting);
    await o.run(); // returns at once: already under way
    assert.equal(calls.filter((c) => c === 'prepareInvocation').length, 1, `calls: ${calls.join(', ')}`);
    await o.stop();
    gate.open();
    await first;
    assert.ok(!calls.includes('run'), `calls: ${calls.join(', ')}`);
  });

  // R36-04: a run-group member cancelled after its first preparation still built, and a
  // Debug member still started its debugger. Driven through the member start itself.
  for (const [name, debugMember] of [
    ['prepareInvocation', false],
    ['prepareRun', false],
    ['prepareInvocation', true],
    ['createDebugConfig', true],
  ] as const) {
    it(`R36-04: group ${debugMember ? 'Debug' : 'Run'} member cancelled while ${name} waits — nothing more starts`, async () => {
      arm(name);
      const groups = new GroupOrchestrator(registry, store, new TaskRunner());
      const group: RunGroup = { id: 'group:g', name: 'g', members: [{ projectId: project.id, dependsOn: [], debug: debugMember }] };
      const controller = new AbortController();
      const startMember = (groups as unknown as {
        startMember(id: string, g: RunGroup, tracked: unknown[], signal: AbortSignal, report: (m: string) => void): Promise<unknown>;
      }).startMember.bind(groups);
      const start = startMember(project.id, group, [], controller.signal, () => {});
      await until(() => gate.waiting);
      const before = started().length;
      controller.abort();
      gate.open();
      await assert.rejects(start, /cancelled/);
      await new Promise((r) => setTimeout(r, debugMember ? 1500 : 0)); // a debuggee would have written by now
      assert.equal(started().length, before, `calls: ${calls.join(', ')}`);
    });
  }

  type StartMember = (id: string, g: RunGroup, tracked: unknown[], signal: AbortSignal, report: (m: string) => void) => Promise<unknown>;
  const memberStarter = (groups: GroupOrchestrator): StartMember =>
    (groups as unknown as { startMember: StartMember }).startMember.bind(groups);
  const groupOf = (member: ProjectInfo): RunGroup => ({ id: 'group:g', name: 'g', members: [{ projectId: member.id, dependsOn: [] }] });

  // R38-02: a cancel that lands while one pre-build command runs used to let the next command
  // run, then the build and the path lookup. Now nothing after the running command starts.
  it('R38-02: group cancelled during the first of two pre-build commands — no second command, build or path lookup', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    const controller = new AbortController();
    const start = memberStarter(new GroupOrchestrator(registry, store, new TaskRunner()))(pre.id, groupOf(pre), [], controller.signal, () => {});
    await until(() => said().includes('pre1'));
    controller.abort();
    await assert.rejects(start, /cancelled/);
    await new Promise((r) => setTimeout(r, 1000)); // a second command would have written by now
    assert.deepEqual(said(), ['pre1']);
    assert.deepEqual(started(), [], `calls: ${calls.join(', ')}`);
    assert.ok(!calls.includes('prepareRun'), `calls: ${calls.join(', ')}`);
  });

  // R38-03: the one-action-per-project rule covered only the single-project commands; a
  // run-group member prepared the same project alongside a Run, and vice versa.
  it('R38-03: a group member is turned away while a Run prepares the project; Stop then stops the Run', async () => {
    arm('prepareRun');
    const runner = new TaskRunner(); // shared, as in the extension
    const o = orchestrator(runner);
    const run = o.run();
    await until(() => gate.waiting);
    const member = memberStarter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {});
    await assert.rejects(member, /busy/);
    assert.equal(calls.filter((c) => c === 'prepareInvocation').length, 1, `calls: ${calls.join(', ')}`);
    await o.stop();
    gate.open();
    await run;
    assert.ok(!calls.includes('run'), `calls: ${calls.join(', ')}`);
  });

  it('R38-03: a Run is turned away while a group member prepares the project; Stop reaches the member', async () => {
    arm('prepareInvocation');
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const member = memberStarter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {});
    await until(() => gate.waiting);
    await o.run(); // returns at once: the member holds the project
    assert.equal(calls.filter((c) => c === 'prepareInvocation').length, 1, `calls: ${calls.join(', ')}`);
    await o.stop(); // the active project's action is the member's
    gate.open();
    await assert.rejects(member, /cancelled/);
    assert.deepEqual(started(), [], `calls: ${calls.join(', ')}`);
  });

  // R40-02: a Stop that lands while the build runs (and the build still succeeds) started
  // prepareRun — a path lookup, an MSBuild evaluation for VS.
  it('R40-02: Stop during a build that succeeds — no path lookup, no run', async () => {
    arm(undefined);
    buildMs = 1500;
    const runner = new TaskRunner();
    // A stop that does not reach the build (VS Code could not end it): the action is flagged,
    // the build succeeds — and still nothing more starts.
    runner.stopTask = () => false;
    const o = orchestrator(runner);
    const run = o.run();
    await until(() => calls.includes('build'));
    await o.stop(); // the test task is not a DevSwitcher one, and the runner's stop is held back: flagged, not terminated
    await run;
    assert.deepEqual(calls, ['prepareInvocation', 'validateAction', 'build'], `calls: ${calls.join(', ')}`);
  });

  // R40-02: a group member stopped while its defaults were seeded still prepared.
  it('R40-02: group member stopped before its preparation — prepareInvocation never starts', async () => {
    arm(undefined);
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const stopped = new Set<string>();
    const member = (new GroupOrchestrator(registry, store, runner) as unknown as {
      startMember(id: string, g: RunGroup, t: unknown[], s: AbortSignal, r: (m: string) => void, stopped: Set<string>): Promise<unknown>;
    }).startMember(project.id, groupOf(project), [], new AbortController().signal, () => {}, stopped);
    void o.stop(); // the member holds the project already; it is seeding its defaults
    await assert.rejects(member, /cancelled/);
    assert.ok(!calls.includes('prepareInvocation'), `calls: ${calls.join(', ')}`);
    // R40-03: the group learns the member was stopped by the user, not that it failed.
    assert.deepEqual([...stopped], [project.id]);
  });

  // R40-01: Delete Build Tree took the Stop ("nothing more will start") and went on to delete
  // the next directory, then reported success.
  it('R40-01: Stop while one build tree is deleted — the next one is kept', async () => {
    arm(undefined);
    // A parent of this run's own, fresh each time, so the deletion can only ever reach what
    // this test made — never a folder of the same name already in the fixture (R42-01).
    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const own = mkdtempSync(join(root, '.ds-r40-'));
    trees = [join(own, 'tree-1'), join(own, 'tree-2')];
    for (const tree of trees) {
      mkdirSync(tree); // not recursive: a tree that already exists is an error, not reused
    }
    const settings = vscode.workspace.getConfiguration('devSwitcher');
    const savedConfirm = settings.inspect<boolean>('confirmDeleteBuildTree')?.globalValue;
    await settings.update('confirmDeleteBuildTree', false, vscode.ConfigurationTarget.Global);
    let deleteGate: () => void = () => {};
    const deleting: string[] = [];
    try {
      const o = orchestrator();
      // Watch the deletion through its own method (VS Code's workspace.fs is read-only).
      const seam = o as unknown as { removeDirectory(dir: string): Promise<void> };
      const realRemove = seam.removeDirectory.bind(o);
      seam.removeDirectory = async (dir) => {
        deleting.push(dir);
        await new Promise<void>((resolve) => {
          deleteGate = resolve;
        });
        return realRemove(dir);
      };
      const removal = o.deleteBuildTree();
      await until(() => deleting.length === 1);
      await o.stop();
      deleteGate();
      await removal;
      assert.equal(deleting.length, 1, 'no second deletion started');
      assert.equal(existsSync(trees[0]), false);
      assert.equal(existsSync(trees[1]), true, 'the second tree was kept');
    } finally {
      await settings.update('confirmDeleteBuildTree', savedConfirm, vscode.ConfigurationTarget.Global); // as it was
      rmSync(own, { recursive: true, force: true }); // only the parent this run made
      trees = [];
    }
  });
  // ─── R40-04 · R40-05 · R40-06: what a run group meets after a project has started ───

  type StartMember6 = (
    id: string,
    g: RunGroup,
    t: unknown[],
    s: AbortSignal,
    r: (m: string) => void,
  ) => Promise<{ ready: Promise<{ started: boolean }>; stillReady?: () => boolean; terminate(): void }>;
  const starter = (groups: GroupOrchestrator): StartMember6 =>
    (groups as unknown as { startMember: StartMember6 }).startMember.bind(groups);

  // R40-04: a group skipped a project as "ready" whenever any task ran — a Build or a Clean
  // too, so its dependents went on as if a service were up. Only a running program counts.
  it('R40-04: a project that is building stops the member as busy; one that is running is skipped as ready', async () => {
    arm(undefined);
    buildMs = 1500;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const build = o.build();
    await until(() => calls.includes('build'));
    await assert.rejects(starter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {}), /busy/);
    await build;

    arm(undefined);
    runMs = 1500;
    const run = o.run();
    await until(() => runner.invocations.current(project.id)?.running === true); // spawned (R44-05)
    const skipped = await starter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {});
    assert.deepEqual(await skipped.ready, { started: true });
    assert.deepEqual(calls.filter((c) => c === 'prepareInvocation').length, 1, `the skipped member prepared nothing: ${calls.join(', ')}`);
    await run;
  });

  // R40-05: a debug session is not a task, so once it started nothing held the project — a
  // Build could run under the debugger, for a single Debug and a group Debug member alike.
  it('R40-05: a single Debug holds the project until its session ends', async () => {
    arm(undefined);
    debugMs = 2500;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    await o.debug();
    await until(() => debugged());
    calls.length = 0;
    await o.build(); // turned away: the session holds the project
    assert.equal(calls.length, 0, `calls: ${calls.join(', ')}`);
    await until(() => runner.invocations.current(project.id) === undefined); // the session ended
    await o.build();
    assert.ok(calls.includes('build'), `after the session a Build runs: ${calls.join(', ')}`);
  });

  it('R40-05: a group Debug member holds the project until its session ends', async () => {
    arm(undefined);
    debugMs = 2500;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const group: RunGroup = { id: 'group:g', name: 'g', members: [{ projectId: project.id, dependsOn: [], debug: true }] };
    await starter(new GroupOrchestrator(registry, store, runner))(project.id, group, [], new AbortController().signal, () => {});
    await until(() => debugged());
    calls.length = 0;
    await o.build();
    assert.equal(calls.length, 0, `calls: ${calls.join(', ')}`);
    assert.equal(runner.invocations.current(project.id)?.running, true, 'other groups skip it as running');
    await until(() => runner.invocations.current(project.id) === undefined);
  });

  // R40-06: a group Run member's post-build ran after the member had let the project go, so
  // a new action could start beside it. The member holds the project through its post-build.
  it('R40-06: a group Run member keeps the project through its post-build', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    await starter(new GroupOrchestrator(registry, store, runner))(post.id, groupOf(post), [], new AbortController().signal, () => {});
    await until(() => said().includes('post1')); // the run exited; its post-build runs
    // The member still holds the project — what closes the gaps a task lock leaves: between
    // the run's exit and the post-build, and between post-build commands. (The command's own
    // task lock alone would turn the Build below away too; the claim is what is new.)
    assert.equal(runner.invocations.current(post.id)?.kind, 'group', 'held by the member through its post-build');
    // R44-02: the program has exited — nothing to depend on: another group finds it busy.
    assert.equal(runner.invocations.current(post.id)?.running, false, 'not running during the post-build');
    await assert.rejects(starter(new GroupOrchestrator(registry, store, runner))(post.id, groupOf(post), [], new AbortController().signal, () => {}), /busy/);
    await store.setActiveProject('fake:post');
    try {
      calls.length = 0;
      await o.build(); // turned away while the post-build runs
      assert.equal(calls.length, 0, `calls: ${calls.join(', ')}`);
      await until(() => runner.invocations.current(post.id) === undefined);
    } finally {
      await store.setActiveProject('fake:svc');
    }
  });
  // R44-02: a single Run kept reporting its program as running through its post-build.
  it('R44-02: a single Run is running while its program lives, not through its post-build', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    await store.setActiveProject('fake:post');
    try {
      const run = o.run();
      await until(() => said().includes('post1')); // the program exited; the post-build runs
      assert.equal(runner.invocations.current(post.id)?.running, false, 'not running during the post-build');
      await assert.rejects(starter(new GroupOrchestrator(registry, store, runner))(post.id, groupOf(post), [], new AbortController().signal, () => {}), /busy/);
      await run;
    } finally {
      await store.setActiveProject('fake:svc');
    }
  });

  // R44-01: sessions were matched by name. Two launches of one name — the first session to
  // end released both projects. Each launch now finds its own session by a tag of its own.
  it('R44-01: two debug sessions of one name — the first to end releases only its own project', async () => {
    arm(undefined);
    debugMsFor.set(project.id, 300);
    debugMsFor.set(pre.id, 4000);
    const runner = new TaskRunner();
    const debugGroup = (member: ProjectInfo): RunGroup => ({ id: 'group:d', name: 'd', members: [{ projectId: member.id, dependsOn: [], debug: true }] });
    const groups = new GroupOrchestrator(registry, store, runner);
    await Promise.all([
      starter(groups)(project.id, debugGroup(project), [], new AbortController().signal, () => {}),
      starter(groups)(pre.id, debugGroup(pre), [], new AbortController().signal, () => {}),
    ]);
    await until(() => runner.invocations.current(project.id) === undefined); // the short session ended
    assert.equal(runner.invocations.current(pre.id)?.running, true, 'the long session still holds its project');
    await until(() => runner.invocations.current(pre.id) === undefined);
  });

  // R44-01, the tight case: both launches waiting for their session at once — a match by
  // name gave both the first session to start, so both "ended" with it.
  it('R44-01: two launches of one name waiting together — each ends with its own session', async () => {
    arm(undefined);
    const config = (ms: number): vscode.DebugConfiguration => ({ type: 'node', request: 'launch', name: 'Debug svc', program: debuggee, args: [String(ms)] });
    const [short, long] = await Promise.all([launchDebugSession(project, config(300)), launchDebugSession(pre, config(4000))]);
    assert.ok(short && long, 'both debuggers started');
    let longEnded = false;
    void long.done.then(() => {
      longEnded = true;
    });
    await short.done;
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(longEnded, false, 'the long session did not end with the short one');
    await long.done;
  });

  // ─── #042: R46-01 · R44-02 · R44-04 · R46-02 ───

  /** A configuration provider in front of js-debug that drops DevSwitcher's tag (and, asked
   *  to, renames the session) — what a provider that rebuilds the configuration does (R46-01). */
  const dropTag = (rename?: string): vscode.Disposable =>
    vscode.debug.registerDebugConfigurationProvider('node', {
      resolveDebugConfiguration: (_folder, config) => {
        const rest: Record<string, unknown> = { ...config };
        delete rest.__devSwitcherLaunch;
        return { ...rest, name: rename ?? config.name } as vscode.DebugConfiguration;
      },
    });

  /** Every debug session that starts and ends while it is open (R50-01 · R50-02). */
  const watchSessions = (): { started: vscode.DebugSession[]; ended: Set<string>; dispose(): void } => {
    const started: vscode.DebugSession[] = [];
    const ended = new Set<string>();
    const subs = [
      vscode.debug.onDidStartDebugSession((s) => started.push(s)),
      vscode.debug.onDidTerminateDebugSession((s) => ended.add(s.id)),
    ];
    return { started, ended, dispose: () => subs.forEach((sub) => sub.dispose()) };
  };
  // A name of its own per test where it can be: a session an earlier test left running makes
  // VS Code number the next one (`Debug svc 2`), and the name match under test never happens.
  const outsideConfig = (ms: number, name = 'Debug svc'): vscode.DebugConfiguration => ({ type: 'node', request: 'launch', name, program: debuggee, args: [String(ms)] });

  // R46-01 → R50-02: with the tag gone, the launch took a session by its name — and a session
  // started outside DevSwitcher under that name could be the one taken. Now nothing is taken
  // on a guess: the launch is untracked, holds nothing, and says so.
  it('R50-02: tag dropped — a single Debug is untracked: it holds nothing for a session it cannot know', async () => {
    arm(undefined);
    debugMs = 1500;
    const provider = dropTag();
    try {
      const runner = new TaskRunner();
      await orchestrator(runner).debug();
      await until(() => debugged());
      assert.equal(runner.invocations.current(project.id), undefined, 'not held — nothing tells its session apart');
      await until(() => vscode.debug.activeDebugSession === undefined); // let it finish
    } finally {
      provider.dispose();
    }
  });

  // R50-02: a launch waiting for its session took a same-named one started outside DevSwitcher
  // meanwhile, and the group's Stop (its terminate) ended that one and left its own running.
  it('R50-02: tag dropped — a waiting launch never takes a same-named session started outside', async () => {
    arm(undefined);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = vscode.debug.registerDebugConfigurationProvider('node', {
      resolveDebugConfiguration: async (_folder, config) => {
        if (config.__devSwitcherLaunch === undefined) {
          return config; // the session started outside DevSwitcher
        }
        const rest: Record<string, unknown> = { ...config };
        delete rest.__devSwitcherLaunch;
        await held; // DevSwitcher's launch waits while the outside session starts
        return rest as vscode.DebugConfiguration;
      },
    });
    const seen = watchSessions();
    let outside: vscode.DebugSession | undefined;
    try {
      const launch = launchDebugSession(project, outsideConfig(3000, 'Debug r50-02'));
      assert.ok(await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0], outsideConfig(20000, 'Debug r50-02')), 'the outside session started');
      outside = seen.started.find((s) => s.parentSession === undefined);
      assert.ok(outside, 'saw the outside session');
      release();
      const launched = await launch;
      assert.ok(launched, 'the debugger started');
      assert.equal(launched.untracked, true, 'no session is this launch\'s by its name');
      launched.terminate(); // what a group's Stop calls
      await new Promise((r) => setTimeout(r, 800));
      assert.ok(!seen.ended.has(outside.id), 'the outside session runs on');
    } finally {
      if (outside) {
        await vscode.debug.stopDebugging(outside);
      }
      seen.dispose();
      provider.dispose();
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  // R50-01: Stop's session list named sessions by `Debug <name>` or folder, so a project's Stop
  // ended a same-named session started outside DevSwitcher. Only a tagged session is ours.
  it('R50-01: Stop ends the project\'s own debug session, never a same-named one started outside', async () => {
    arm(undefined);
    debugMs = 20000;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    // As extension.ts wires it.
    const subs = [
      vscode.debug.onDidStartDebugSession((s) => o.noteDebugSessionStarted(s)),
      vscode.debug.onDidTerminateDebugSession((s) => o.noteDebugSessionEnded(s)),
    ];
    const seen = watchSessions();
    let outside: vscode.DebugSession | undefined;
    try {
      assert.ok(await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0], outsideConfig(20000)), 'the outside session started');
      outside = seen.started.find((s) => s.parentSession === undefined);
      assert.ok(outside, 'saw the outside session');
      await o.stop(); // `svc` is active; only the outside `Debug svc` runs
      await new Promise((r) => setTimeout(r, 800));
      assert.ok(!seen.ended.has(outside.id), 'Stop left the outside session alone');
      await o.debug();
      await until(() => runner.invocations.current(project.id)?.running === true);
      await o.stop();
      await until(() => runner.invocations.current(project.id) === undefined); // its own session ended
      assert.ok(!seen.ended.has(outside.id), 'stopping its own session, Stop still left the outside one');
    } finally {
      if (outside) {
        await vscode.debug.stopDebugging(outside);
      }
      seen.dispose();
      for (const sub of subs) {
        sub.dispose();
      }
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  it('R46-01: tag dropped and renamed — the launch does not wait for a session it cannot know', async () => {
    arm(undefined);
    debugMs = 1500;
    const provider = dropTag('renamed by a provider');
    try {
      const launched = await launchDebugSession(project, { type: 'node', request: 'launch', name: 'Debug svc', program: debuggee, args: ['1500'] });
      assert.ok(launched, 'the debugger started');
      await launched.done; // at once: told the user it cannot be tracked, held nothing
      assert.equal(launched.isRunning(), false);
      assert.equal(launched.untracked, true, 'says it is untracked (R48-01)');
      await until(() => vscode.debug.activeDebugSession === undefined); // let it finish
    } finally {
      provider.dispose();
    }
  });


  // R44-02 (#042): the run task's lock went in the event that ended it, the "running" flag a
  // tick later — a group started in between skipped the project as ready.
  for (const single of [true, false]) {
    it(`R44-02: a group started in the event that ends a ${single ? 'single' : 'group'} Run finds the project busy`, async () => {
      arm(undefined);
      runMs = 600;
      const runner = new TaskRunner();
      const groups = new GroupOrchestrator(registry, store, runner);
      const first = single
        ? orchestrator(runner).run()
        : starter(groups)(project.id, groupOf(project), [], new AbortController().signal, () => {});
      await until(() => runner.invocations.current(project.id)?.running === true);
      let second: Promise<unknown> | undefined;
      let rejection: unknown;
      let runningThen: boolean | undefined;
      const sub = vscode.tasks.onDidEndTaskProcess((event) => {
        const def = event.execution.task.definition as { what?: string };
        if (def.what === 'run' && second === undefined) {
          runningThen = runner.invocations.current(project.id)?.running;
          // Its refusal is taken at once (R62-02): handled only after a later poll, it left
          // an unhandled-rejection warning in the extension host.
          second = starter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {}).catch(
            (error: unknown) => {
              rejection = error;
            },
          );
        }
      });
      try {
        await first;
        await until(() => second !== undefined);
        assert.equal(runningThen, false, 'not running in the event that ended it');
        await second;
        assert.match(rejection instanceof Error ? rejection.message : String(rejection), /busy/);
      } finally {
        sub.dispose();
        await until(() => runner.invocations.current(project.id) === undefined);
      }
    });
  }

  // R44-04: a member whose program ended on its own left the group while its post-build
  // still ran, so the group's Stop said "not running" and the command ran on.
  it('R44-04: Stop Group ends a member\'s running post-build', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    runMs = 200;
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const group: RunGroup = { id: 'group:post', name: 'post', members: [{ projectId: post.id, dependsOn: [] }] };
    await store.saveGroup(group);
    try {
      await groups.runGroup(group.id);
      await until(() => said().includes('post1')); // the program exited; its post-build runs
      assert.equal(groups.isRunning(group.id), true, 'still in the group through its post-build');
      const stopAt = Date.now();
      await groups.stopGroup(group.id);
      await until(() => runner.invocations.current(post.id) === undefined);
      assert.ok(Date.now() - stopAt < 1200, `the post-build was ended, not waited out (${Date.now() - stopAt} ms)`);
      assert.equal(groups.isRunning(group.id), false);
    } finally {
      await store.deleteGroup(group.id);
    }
  });

  // R46-02: a member another group had started was skipped as ready at once — before the
  // other group's port gate passed, and without this group's own gate.
  it('R46-02: a skipped shared member waits for the group that started it, then for its own gate', async () => {
    arm(undefined);
    runMs = 20000;
    const freePort = async (): Promise<number> => {
      const probe = net.createServer();
      await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
      const { port } = probe.address() as net.AddressInfo;
      await new Promise((resolve) => probe.close(resolve));
      return port;
    };
    const port = await freePort();
    const closed = await freePort();
    const gated = (id: string, gatePort: number, timeoutMs: number): RunGroup => ({
      id,
      name: id,
      members: [{ projectId: project.id, dependsOn: [], readiness: { kind: 'port', port: gatePort, timeoutMs } }],
    });
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const memberOf = starter(groups);
    const first = (await memberOf(project.id, gated('group:a', port, 8000), [], new AbortController().signal, () => {})) as {
      ready: Promise<{ started: boolean }>;
      terminate(): void;
    };
    const server = net.createServer();
    try {
      await until(() => runner.invocations.current(project.id)?.running === true);
      const skipped = await memberOf(project.id, gated('group:b', port, 8000), [], new AbortController().signal, () => {});
      let skippedReady: boolean | undefined;
      void skipped.ready.then((r) => {
        skippedReady = r.started;
      });
      await new Promise((r) => setTimeout(r, 600));
      assert.equal(skippedReady, undefined, 'waits while the first group\'s gate waits');
      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
      assert.deepEqual(await first.ready, { started: true });
      assert.deepEqual(await skipped.ready, { started: true });
      // Its own gate counts too: the first group's passed, this one's port never opens.
      const own = await memberOf(project.id, gated('group:c', closed, 800), [], new AbortController().signal, () => {});
      assert.deepEqual(await own.ready, { started: false });
      assert.equal(calls.filter((c) => c === 'run').length, 1, `one program for all three: ${calls.join(', ')}`);
    } finally {
      server.close();
      first.terminate();
      await until(() => runner.invocations.current(project.id) === undefined);
    }
  });

  // ─── #044: R48-01 · R48-02 · R48-03 · R48-04 ───

  // R48-01, the group's side: an untracked member was reported as run and left the group
  // without a word. The group now names it as untracked. (Tag dropped is enough — R50-02.)
  it('R48-01: an untracked debug member is reported as untracked, not tracked as run', async () => {
    arm(undefined);
    debugMs = 1500;
    const provider = dropTag();
    try {
      const runner = new TaskRunner();
      const group: RunGroup = { id: 'group:g', name: 'g', members: [{ projectId: project.id, dependsOn: [], debug: true }] };
      const tracked: unknown[] = [];
      const untracked = new Set<string>();
      const member = await (new GroupOrchestrator(registry, store, runner) as unknown as {
        startMember(id: string, g: RunGroup, t: unknown[], s: AbortSignal, r: (m: string) => void, stopped?: Set<string>, untracked?: Set<string>): Promise<{ ready: Promise<{ started: boolean }> }>;
      }).startMember(project.id, group, tracked, new AbortController().signal, () => {}, new Set(), untracked);
      assert.deepEqual(await member.ready, { started: true });
      assert.deepEqual([...untracked], [project.id]);
      assert.equal(tracked.length, 0, 'nothing the group could stop');
      await new Promise((r) => setTimeout(r, 2000)); // let the debuggee finish
    } finally {
      provider.dispose();
    }
  });

  // R48-02: a group's teardown reached its old member's handle after that member was over and
  // a single Run of the project had started its own post-build — and ended that post-build.
  it('R48-02: an old member\'s teardown leaves a later Run\'s post-build alone', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    runMs = 100;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const old = (await starter(new GroupOrchestrator(registry, store, runner))(post.id, groupOf(post), [], new AbortController().signal, () => {})) as unknown as {
      terminate(): void;
    };
    await until(() => said().filter((s) => s === 'post1').length === 1);
    await until(() => runner.invocations.current(post.id) === undefined); // the member is over
    await store.setActiveProject('fake:post');
    try {
      const run = o.run();
      await until(() => said().filter((s) => s === 'post1').length === 2); // the Run's post-build
      const at = Date.now();
      old.terminate(); // the old group tears down
      await run;
      assert.ok(Date.now() - at > 1000, `the Run's post-build ran its course (${Date.now() - at} ms)`);
    } finally {
      await store.setActiveProject('fake:svc');
    }
  });

  // R48-03: a shared member ended while a second group waited on the first group's probe; the
  // probe then passed late and both groups took the gone member as ready.
  it('R48-03: a member that ends during its probe is not ready — for its group or one that skips it', async () => {
    arm(undefined);
    runMs = 1200;
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address() as net.AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const gated = (id: string): RunGroup => ({
      id,
      name: id,
      members: [{ projectId: project.id, dependsOn: [], readiness: { kind: 'port', port, timeoutMs: 15000 } }],
    });
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const first = await starter(groups)(project.id, gated('group:a'), [], new AbortController().signal, () => {});
    await until(() => runner.invocations.current(project.id)?.running === true);
    const skipped = await starter(groups)(project.id, gated('group:b'), [], new AbortController().signal, () => {});
    await until(() => runner.invocations.current(project.id) === undefined); // the member exited
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)); // a probe would pass now
    try {
      const at = Date.now();
      assert.deepEqual(await first.ready, { started: false }, 'its own group');
      assert.deepEqual(await skipped.ready, { started: false }, 'the group that skipped it');
      assert.ok(Date.now() - at < 5000, 'the probe stopped with the member, not at its 15 s timeout');
    } finally {
      server.close();
    }
  });

  // ─── #047: R52-01 · R52-03 (R52-02 is the sequencer's, unit-tested) ───

  // R52-01: VS Code restarts a debugpy / cppvsdbg session by ending it and starting the same
  // session (same id, same tag) again. The launcher forgot the tag at the end, so the
  // restarted session was nobody's: no Stop button, and Stop did not reach it.
  it('R52-01: a restarted session is still the project\'s for Stop', async () => {
    arm(undefined);
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const subs = [
      vscode.debug.onDidStartDebugSession((s) => o.noteDebugSessionStarted(s)),
      vscode.debug.onDidTerminateDebugSession((s) => o.noteDebugSessionEnded(s)),
    ];
    const seen = watchSessions();
    const tracked = (): number => (o as unknown as { debugSessions: Map<string, unknown> }).debugSessions.size;
    try {
      const launched = await launchDebugSession(project, outsideConfig(20000, 'Debug r52-01'));
      assert.ok(launched && launched.untracked !== true, 'tracked');
      const root = seen.started.find((s) => s.parentSession === undefined);
      assert.ok(root, 'saw the session');
      // What a Restart does to the session, as seen from here: it ends, and the same session
      // starts again (VS Code 1.148.0 DebugService.restartSession for an adapter that does not
      // restart by itself). The end the launch sees; the second start is the event replayed.
      await vscode.debug.stopDebugging(root);
      await launched.done; // the launch is over, as before (R52-01 keeps only who owns it)
      await until(() => tracked() === 0);
      o.noteDebugSessionStarted(root); // the restarted session's start event
      assert.equal(tracked(), 1, 'the restarted session is still the project\'s');
    } finally {
      seen.dispose();
      for (const sub of subs) {
        sub.dispose();
      }
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  // R54-01: keeping the tag for a Restart also let a session started outside, under a new id,
  // with the tag copied into its configuration, pass for the project's — and Stop ended it.
  // Once the launch found its session, the session id is the proof, not the tag.
  it('R54-01: a session started outside with a finished launch\'s tag copied is not the project\'s', async () => {
    arm(undefined);
    const o = orchestrator();
    const subs = [
      vscode.debug.onDidStartDebugSession((s) => o.noteDebugSessionStarted(s)),
      vscode.debug.onDidTerminateDebugSession((s) => o.noteDebugSessionEnded(s)),
    ];
    const seen = watchSessions();
    const tracked = (): number => (o as unknown as { debugSessions: Map<string, unknown> }).debugSessions.size;
    let outside: vscode.DebugSession | undefined;
    try {
      const launched = await launchDebugSession(project, outsideConfig(20000, 'Debug r54-01'));
      assert.ok(launched && launched.untracked !== true, 'tracked');
      const root = seen.started.find((s) => s.parentSession === undefined);
      const tag = root ? launchTagOf(root) : undefined;
      assert.ok(root && tag, 'saw the session and its tag');
      await vscode.debug.stopDebugging(root);
      await launched.done;
      await until(() => tracked() === 0);
      const before = seen.started.length;
      assert.ok(
        await vscode.debug.startDebugging(vscode.workspace.workspaceFolders![0], { ...outsideConfig(20000, 'Debug r54-01 copy'), __devSwitcherLaunch: tag }),
        'the outside session started',
      );
      outside = seen.started.slice(before).find((s) => s.parentSession === undefined);
      assert.ok(outside && outside.id !== root.id, 'a new session id');
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(tracked(), 0, 'not the project\'s: Stop and its button leave it alone');
      o.noteDebugSessionStarted(root); // the found session's Restart still is (R52-01)
      assert.equal(tracked(), 1);
    } finally {
      if (outside) {
        await vscode.debug.stopDebugging(outside);
      }
      seen.dispose();
      for (const sub of subs) {
        sub.dispose();
      }
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  // R58-01: a group's teardown reached a debug member's handle after its launch was over; the
  // session had been restarted under the same id (a run the group no longer held), and the old
  // handle stopped it. A launch that is over stops nothing.
  it('R58-01: a launch that is over stops nothing — not a session restarted under its id', async () => {
    arm(undefined);
    const debug = vscode.debug as unknown as { stopDebugging: (session?: vscode.DebugSession) => Thenable<void> };
    const original = debug.stopDebugging;
    const stopped: Array<string | undefined> = [];
    try {
      const launched = await launchDebugSession(project, outsideConfig(20000, 'Debug r58-01'));
      assert.ok(launched && launched.untracked !== true, 'tracked');
      launched.terminate(); // while it runs, its handle stops it
      await launched.done;
      debug.stopDebugging = (session?: vscode.DebugSession) => {
        stopped.push(session?.id);
        return Promise.resolve();
      };
      launched.terminate(); // a teardown reaching the handle after the launch was over
      await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(stopped, [], 'the old handle asked VS Code to stop nothing');
    } finally {
      debug.stopDebugging = original;
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  // R60-01: a group's teardown reached a run member's handle after its program was over; a
  // single Run of the project had started the same task since, which VS Code gives the same
  // id, and the old handle's terminate ended it. A run that is over stops nothing.
  it('R60-01: a run that is over stops nothing — not a later Run of the same task', async () => {
    arm(undefined);
    runMs = 300;
    const runner = new TaskRunner();
    const o = orchestrator(runner);
    const old = await starter(new GroupOrchestrator(registry, store, runner))(project.id, groupOf(project), [], new AbortController().signal, () => {});
    assert.deepEqual(await old.ready, { started: true });
    await until(() => runner.invocations.current(project.id) === undefined); // the member is over
    runMs = 3000;
    const run = o.run();
    await until(() => runner.invocations.current(project.id)?.running === true); // the Run's program lives
    const at = Date.now();
    old.terminate(); // the old group tears down
    // Before the fix the Run never came back: its program was ended under it.
    const back = await Promise.race([run.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8000))]);
    assert.ok(back, 'the Run came back on its own');
    assert.ok(Date.now() - at > 2000, `the Run's program ran its course (${Date.now() - at} ms)`);
  });

  // ─── #052: R62-01 — a stop that comes before the process spawns ───

  /** Run `act` right after the first `what` task is asked for — VS Code handed out its
   *  execution, its process has not spawned yet (`handed`), or the request is out and VS Code
   *  has not answered yet (`requested`, R64-02) — and note whether it had spawned by then. */
  const onAsked = (what: string, act: () => void, when: 'handed' | 'requested' = 'handed'): { spawnedThen?: boolean; dispose(): void } => {
    type Execute = (task: vscode.Task) => Thenable<vscode.TaskExecution>;
    const tasks = vscode.tasks as unknown as { executeTask: Execute };
    const original = tasks.executeTask;
    let mine: vscode.TaskExecution | undefined;
    let spawned = false;
    const sub = vscode.tasks.onDidStartTaskProcess((event) => {
      if (event.execution === mine) {
        spawned = true;
      }
    });
    const seen: { spawnedThen?: boolean; dispose(): void } = {
      dispose: () => {
        tasks.executeTask = original;
        sub.dispose();
      },
    };
    let requested = false;
    tasks.executeTask = async (task) => {
      const answer = original.call(vscode.tasks, task);
      if (when === 'requested' && (task.definition as { what?: string }).what === what && !requested) {
        requested = true;
        seen.spawnedThen = false; // no execution yet, let alone a process
        act();
      }
      const execution = await answer;
      if (when === 'handed' && (task.definition as { what?: string }).what === what && mine === undefined) {
        mine = execution;
        setImmediate(() => {
          seen.spawnedThen = spawned;
          act();
        });
      }
      return execution;
    };
    return seen;
  };

  /** Every notification shown while it is open. */
  const captureMessages = (): { list: string[]; dispose(): void } => {
    type Show = (message: string) => Thenable<unknown>;
    const window = vscode.window as unknown as Record<string, Show>;
    const kinds = ['showInformationMessage', 'showWarningMessage', 'showErrorMessage'];
    const originals = kinds.map((kind) => window[kind]);
    const list: string[] = [];
    for (const kind of kinds) {
      window[kind] = (message: string) => {
        list.push(message);
        return Promise.resolve(undefined);
      };
    }
    return {
      list,
      dispose: () => kinds.forEach((kind, i) => {
        window[kind] = originals[i];
      }),
    };
  };

  // R62-01: Stop Group right after a member's task was asked for, before its process spawned:
  // VS Code had no task to end yet, so the stop was lost — the group said "stopped", then
  // "started 1 member(s)", and the member ran on.
  it('R62-01: Stop Group before a member\'s process spawns stops it, and the group says only that it stopped', async () => {
    arm(undefined);
    runMs = 20000;
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const group: RunGroup = { id: 'group:r62-01a', name: 'r62-01a', members: [{ projectId: project.id, dependsOn: [] }] };
    await store.saveGroup(group);
    const seen = onAsked('run', () => void groups.stopGroup(group.id));
    const messages = captureMessages();
    try {
      await groups.runGroup(group.id);
      await until(() => seen.spawnedThen !== undefined);
      assert.equal(seen.spawnedThen, false, 'stopped before the spawn');
      await until(() => runner.invocations.current(project.id) === undefined);
      assert.ok(!messages.list.some((m) => /started \d+ member/.test(m)), `messages: ${messages.list.join(' | ')}`);
      assert.ok(messages.list.some((m) => /stopped run group "r62-01a"/.test(m)), `messages: ${messages.list.join(' | ')}`);
    } finally {
      seen.dispose();
      messages.dispose();
    }
  });

  // R62-01, the same Stop Group a layer later: it stopped what was running, but the start went
  // on — a member still preparing came up after the group was stopped.
  it('R62-01: Stop Group while a later member prepares — that member does not start', async () => {
    arm('prepareRun');
    runMs = 20000;
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const group: RunGroup = {
      id: 'group:r62-01b',
      name: 'r62-01b',
      members: [
        { projectId: project.id, dependsOn: [] },
        { projectId: post.id, dependsOn: [project.id] },
      ],
    };
    await store.saveGroup(group);
    const messages = captureMessages();
    try {
      const run = groups.runGroup(group.id);
      await until(() => gate.waiting);
      const first = gate;
      first.open(); // the first member's path lookup
      await until(() => gate !== first && gate.waiting); // the second member's
      await groups.stopGroup(group.id);
      gate.open();
      await run;
      assert.equal(calls.filter((c) => c === 'run').length, 1, `the second member never started: ${calls.join(', ')}`);
      await until(() => runner.invocations.current(project.id) === undefined && runner.invocations.current(post.id) === undefined);
      assert.ok(!messages.list.some((m) => /started \d+ member/.test(m)), `messages: ${messages.list.join(' | ')}`);
    } finally {
      messages.dispose();
    }
  });

  // R64-01: a starting group's first member ended while the next one prepared. With every member
  // it tracked over, the group left the running list mid-start — Stop All passed it by, and
  // Stop Group said "not running" even once the next member ran.
  it('R64-01: a starting group whose first member is over stays listed — Stop All still stops its start', async () => {
    arm('prepareRun');
    runMs = 300; // the first member's program ends at once
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const group: RunGroup = {
      id: 'group:r64-01',
      name: 'r64-01',
      members: [
        { projectId: project.id, dependsOn: [] },
        { projectId: post.id, dependsOn: [project.id] },
      ],
    };
    await store.saveGroup(group);
    const messages = captureMessages();
    try {
      const run = groups.runGroup(group.id);
      await until(() => gate.waiting);
      const first = gate;
      first.open(); // the first member's path lookup
      await until(() => gate !== first && gate.waiting); // the second member's
      await until(() => calls.includes('run') && runner.invocations.current(project.id) === undefined); // the first is over
      assert.ok(groups.runningGroupIds().includes(group.id), 'still listed while it starts');
      await groups.stopAll();
      gate.open();
      await run;
      assert.equal(calls.filter((c) => c === 'run').length, 1, `the second member never started: ${calls.join(', ')}`);
      assert.ok(!groups.runningGroupIds().includes(group.id), 'off the list once the start is over');
      assert.ok(!messages.list.some((m) => /started \d+ member/.test(m)), `messages: ${messages.list.join(' | ')}`);
      assert.equal(messages.list.filter((m) => /stopped run group "r64-01"/.test(m)).length, 1, `messages: ${messages.list.join(' | ')}`);
    } finally {
      messages.dispose();
      gate.open(); // a failed assertion above must not leave the second member waiting
      await until(() => runner.invocations.current(post.id) === undefined);
    }
  });

  // R66-01: a start that threw (a readiness URL that is no URL) after its first member was over
  // and with an untracked debug member left nothing to track — yet stayed listed as running,
  // so Stop Group said "not running" and the group's next start was turned away.
  it('R66-01: a start that throws with nothing left running leaves the list — the group can start again', async () => {
    arm('createDebugConfig');
    runMs = 300; // the first member's program ends at once
    const provider = dropTag(); // the debug member cannot be tracked
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const group: RunGroup = {
      id: 'group:r66-01',
      name: 'r66-01',
      members: [
        { projectId: project.id, dependsOn: [] },
        // Passes the group check (http://…), yet is no URL: the probe throws ERR_INVALID_URL.
        { projectId: post.id, dependsOn: [project.id], debug: true, readiness: { kind: 'http', url: 'http://[bad', timeoutMs: 2000 } },
      ],
    };
    await store.saveGroup(group);
    const messages = captureMessages();
    try {
      const run = groups.runGroup(group.id);
      await until(() => gate.waiting); // the second member resolves its debugger
      await until(() => calls.includes('run') && runner.invocations.current(project.id) === undefined); // the first is over
      gate.open();
      await run.catch(() => undefined); // the readiness check throws
      await until(() => runner.invocations.current(post.id) === undefined);
      assert.ok(!groups.runningGroupIds().includes(group.id), 'nothing of it runs: off the list');
      await store.saveGroup({ ...group, members: [{ projectId: project.id, dependsOn: [] }] });
      await groups.runGroup(group.id);
      assert.ok(!messages.list.some((m) => /already running/.test(m)), `messages: ${messages.list.join(' | ')}`);
      await until(() => runner.invocations.current(project.id) === undefined);
    } finally {
      messages.dispose();
      provider.dispose();
      gate.open();
    }
  });

  // R62-01, a single Run: the project's Stop right after the Run's task was asked for, before
  // its process spawned — the same window as the group's.
  for (const [what, when] of [
    ['run', 'handed'],
    ['build', 'handed'],
    ['run', 'requested'],
    ['build', 'requested'],
  ] as const) {
    const label = what === 'run' ? 'Run\'s program' : 'Run\'s build';
    const name =
      when === 'handed'
        ? `R62-01: Stop before a ${label} spawns stops it`
        : `R64-02: Stop after a ${label} is requested, before VS Code answers, stops it`;
    it(name, async () => {
      arm(undefined);
      runMs = 20000;
      buildMs = what === 'build' ? 20000 : 0;
      taskType = 'devSwitcher.test'; // a DevSwitcher task: what Stop ends
      const runner = new TaskRunner();
      const o = orchestrator(runner);
      const seen = onAsked(what, () => void o.stop(), when);
      try {
        const at = Date.now();
        await o.run();
        assert.equal(seen.spawnedThen, false, 'stopped before the spawn');
        assert.ok(Date.now() - at < 10000, `stopped, not run to its end (${Date.now() - at} ms)`);
        if (what === 'build') {
          assert.ok(!calls.includes('run'), `nothing ran after the stopped build: ${calls.join(', ')}`);
        }
      } finally {
        seen.dispose();
      }
    });
  }

  // R52-03: a finished readiness check of a long-lived shared program stayed attached to its
  // end (and aborted its finished probe then). It lets go as soon as it is over.
  it('R52-03: a finished readiness check stops listening for the program\'s end', async () => {
    arm(undefined);
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const groups = new GroupOrchestrator(registry, store, new TaskRunner()) as unknown as {
        gateReadiness(
          spawn: Promise<{ started: boolean }>,
          readiness: unknown,
          name: string,
          signal: AbortSignal,
          report: (m: string) => void,
          live: { alive: () => boolean; onEnd: (listener: () => void) => () => void },
        ): Promise<{ started: boolean }>;
      };
      let listening = 0;
      const live = {
        alive: () => true,
        onEnd: () => {
          listening++;
          return () => {
            listening--;
          };
        },
      };
      for (let i = 0; i < 5; i++) {
        const result = await groups.gateReadiness(Promise.resolve({ started: true }), { kind: 'port', port, timeoutMs: 5000 }, 'svc', new AbortController().signal, () => {}, live);
        assert.deepEqual(result, { started: true });
      }
      assert.equal(listening, 0, 'every finished check let go of the program\'s end');
    } finally {
      server.close();
    }
  });

  // ─── #045: R50-03 · R50-04 (R50-01 · R50-02 above, with the tag-dropped tests) ───

  // R50-03: a program another group started ended while this group probed it with its own
  // gate — the probe went on to its timeout; and a skipped program that answered ready, then
  // ended while a sibling still came up, still counted as ready for its layer.
  it('R50-03: a skipped program that ends stops this group\'s own probe at once, and is no longer ready', async () => {
    arm(undefined);
    runMs = 20000;
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port: closed } = probe.address() as net.AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const runner = new TaskRunner();
    const groups = new GroupOrchestrator(registry, store, runner);
    const first = await starter(groups)(project.id, groupOf(project), [], new AbortController().signal, () => {});
    try {
      await until(() => runner.invocations.current(project.id)?.running === true);
      const plain = await starter(groups)(project.id, groupOf(project), [], new AbortController().signal, () => {});
      assert.deepEqual(await plain.ready, { started: true }, 'skipped as ready');
      assert.notEqual(plain.stillReady?.(), false, 'and still ready while it runs');
      const gatedGroup: RunGroup = {
        id: 'group:b',
        name: 'b',
        members: [{ projectId: project.id, dependsOn: [], readiness: { kind: 'port', port: closed, timeoutMs: 15000 } }],
      };
      const gated = await starter(groups)(project.id, gatedGroup, [], new AbortController().signal, () => {});
      await new Promise((r) => setTimeout(r, 300)); // its own probe is under way
      const at = Date.now();
      first.terminate();
      assert.deepEqual(await gated.ready, { started: false });
      assert.ok(Date.now() - at < 5000, `the probe stopped with the program, not at its 15 s timeout (${Date.now() - at} ms)`);
      assert.equal(plain.stillReady?.(), false, 'ended: no longer ready for its layer');
    } finally {
      first.terminate();
      await until(() => runner.invocations.current(project.id) === undefined);
    }
  });

  // R50-04: a debug member that could not be tracked started, then a later member failed —
  // the group said every started member was stopped, though it could not stop that one.
  it('R50-04: an aborted group does not claim to have stopped a debug member it could not track', async () => {
    arm(undefined);
    debugMs = 1500;
    const provider = dropTag();
    const group: RunGroup = {
      id: 'group:r50-04',
      name: 'r50-04',
      members: [
        { projectId: project.id, dependsOn: [], debug: true },
        { projectId: 'fake:gone', dependsOn: [project.id] }, // not a project: fails to start
      ],
    };
    await store.saveGroup(group);
    const window = vscode.window as unknown as { showErrorMessage: (message: string) => Thenable<unknown> };
    const original = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = (message: string) => {
      errors.push(message);
      return Promise.resolve(undefined);
    };
    try {
      await new GroupOrchestrator(registry, store, new TaskRunner()).runGroup(group.id);
      const result = errors.find((message) => message.includes('aborted'));
      assert.ok(result, `the group reported its abort: ${errors.join(' | ')}`);
      assert.match(result, /except "svc"/, 'names the member it could not stop');
    } finally {
      window.showErrorMessage = original;
      await store.deleteGroup(group.id);
      provider.dispose();
    }
    await until(() => vscode.debug.activeDebugSession === undefined);
  });

  // ─── R58-01 follow-up (#058): the dependency is checked on the member's way to start ───

  // A service the member depends on ended while the member ran its pre-build: the member went
  // on to build and start its program, and only then did the group (R56-01) fail and tear it
  // down. It now starts nothing more — not its next pre-build command, its build or its run.
  it('R58-01 follow-up: a member whose dependency ends while it prepares starts nothing more', async () => {
    arm(undefined);
    runMs = 20000;
    rmSync(events, { force: true });
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    const group: RunGroup = {
      id: 'group:r58-follow-up',
      name: 'r58-follow-up',
      members: [
        { projectId: project.id, dependsOn: [], readiness: { kind: 'port', port, timeoutMs: 5000 } },
        { projectId: pre.id, dependsOn: [project.id] }, // its pre-build takes 1.5 s
      ],
    };
    await store.saveGroup(group);
    const window = vscode.window as unknown as { showErrorMessage: (message: string) => Thenable<unknown> };
    const original = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = (message: string) => {
      errors.push(message);
      return Promise.resolve(undefined);
    };
    const runner = new TaskRunner();
    try {
      const run = new GroupOrchestrator(registry, store, runner).runGroup(group.id);
      await until(() => said().includes('pre1'));
      for (const execution of vscode.tasks.taskExecutions) {
        if ((execution.task.definition as { what?: string }).what === 'run') {
          execution.terminate(); // the service ends while "pre" runs its first pre-build command
        }
      }
      await run;
      assert.deepEqual(calls.filter((c) => c === 'run'), ['run'], `only the service ran: ${calls.join(', ')}`);
      assert.deepEqual(calls.filter((c) => c === 'build'), ['build'], `only the service built: ${calls.join(', ')}`);
      assert.ok(!said().includes('pre2'), `no further pre-build command: ${said().join(', ')}`);
      const result = errors.find((message) => message.includes('aborted'));
      assert.ok(result, `the group reported its abort: ${errors.join(' | ')}`);
      assert.match(result, /"svc" was ready, then ended/, 'names the dependency that ended');
      assert.equal(errors.length, 1, `said once, not again by the member: ${errors.join(' | ')}`);
    } finally {
      window.showErrorMessage = original;
      await store.deleteGroup(group.id);
      server.close();
      await until(() => runner.invocations.current(project.id) === undefined && runner.invocations.current(pre.id) === undefined);
    }
  });

  // ─── R70 (#059): what the member's own steps say, and the gaps around them ───

  type StartMember8 = (
    id: string,
    g: RunGroup,
    tracked: unknown[],
    signal: AbortSignal,
    report: (m: string) => void,
    stoppedMembers: Set<string> | undefined,
    untrackedMembers: Set<string> | undefined,
    dependenciesUp: () => boolean,
  ) => Promise<unknown>;
  const memberWithDependency = (runner: TaskRunner): StartMember8 => {
    const groups = new GroupOrchestrator(registry, store, runner);
    return (groups as unknown as { startMember: StartMember8 }).startMember.bind(groups);
  };
  const catchErrors = (): { errors: string[]; restore: () => void } => {
    const window = vscode.window as unknown as { showErrorMessage: (message: string) => Thenable<unknown> };
    const original = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = (message: string) => {
      errors.push(message);
      return Promise.resolve(undefined);
    };
    return { errors, restore: () => (window.showErrorMessage = original) };
  };

  // R70-01: the member's build failed on its own (exit 23) while its dependency ended. The
  // dependency's end was reported instead, and the build's failure was lost.
  it('R70-01: a member whose own build fails while its dependency ends reports the build failure', async () => {
    arm(undefined);
    buildMs = 1500;
    buildExit = 23;
    let up = true;
    const { errors, restore } = catchErrors();
    const runner = new TaskRunner();
    try {
      const start = memberWithDependency(runner)(project.id, groupOf(project), [], new AbortController().signal, () => {}, undefined, undefined, () => up);
      await until(() => calls.includes('build'));
      up = false; // the dependency ends while the build runs
      await assert.rejects(start, /build failed for svc \(exit 23\)/);
      assert.ok(!calls.includes('run'), `calls: ${calls.join(', ')}`);
      assert.ok(errors.some((message) => /build failed for svc \(exit 23\)/.test(message)), `the member said why: ${errors.join(' | ')}`);
    } finally {
      restore();
      await until(() => runner.invocations.current(project.id) === undefined);
    }
  });

  // R70-01: the same for a build-event command — its failure, command and all, is reported;
  // the next command does not run.
  it('R70-01: a member whose own pre-build command fails while its dependency ends reports that command', async () => {
    arm(undefined);
    rmSync(events, { force: true });
    await store.setInvocation(pre.id, 'dev', { preBuild: [`node "${say}" fail1 1500 41`, `node "${say}" pre2`] });
    let up = true;
    const { errors, restore } = catchErrors();
    const runner = new TaskRunner();
    try {
      const start = memberWithDependency(runner)(pre.id, groupOf(pre), [], new AbortController().signal, () => {}, undefined, undefined, () => up);
      await until(() => said().includes('fail1'));
      up = false; // the dependency ends while the failing command runs
      await assert.rejects(start, /pre-build command failed \(exit [^)]+\): .*fail1/);
      assert.deepEqual(said(), ['fail1'], 'no further command');
      assert.deepEqual(started(), [], `calls: ${calls.join(', ')}`);
      assert.ok(errors.some((message) => /pre-build command failed .*fail1/.test(message)), `the member said why: ${errors.join(' | ')}`);
    } finally {
      restore();
      await store.setInvocation(pre.id, 'dev', { preBuild });
      await until(() => runner.invocations.current(pre.id) === undefined);
    }
  });

  // R70-03: between the preparation and the adapter's check nothing asked; a CMake check whose
  // cache was dropped meanwhile configured again after the dependency had ended.
  it('R70-03: a member whose dependency ends while it prepares does not go on to the adapter check', async () => {
    arm('prepareInvocation');
    let up = true;
    const { errors, restore } = catchErrors();
    const runner = new TaskRunner();
    try {
      const start = memberWithDependency(runner)(project.id, groupOf(project), [], new AbortController().signal, () => {}, undefined, undefined, () => up);
      await until(() => gate.waiting);
      up = false;
      gate.open();
      await assert.rejects(start, /a member it depends on ended/);
      assert.deepEqual(calls, ['prepareInvocation'], 'no check, build or run');
      assert.deepEqual(errors, [], 'the group names the dependency; the member says nothing of its own');
    } finally {
      restore();
      await until(() => runner.invocations.current(project.id) === undefined);
    }
  });

  // R70-02: the service ended while its dependent's readiness probe waited on a port that never
  // opens. The group waited out the probe's timeout and named the dependent. It now stops at
  // the service's end and names the service.
  it('R70-02: a dependency that ends while its dependent is probed is reported at once, by name', async () => {
    arm(undefined);
    runMs = 20000;
    rmSync(events, { force: true });
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    const closed = net.createServer(); // a port nothing listens on
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const closedPort = (closed.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const group: RunGroup = {
      id: 'group:r70-02',
      name: 'r70-02',
      members: [
        { projectId: project.id, dependsOn: [], readiness: { kind: 'port', port, timeoutMs: 5000 } },
        { projectId: pre.id, dependsOn: [project.id], readiness: { kind: 'port', port: closedPort, timeoutMs: 15000 } },
      ],
    };
    await store.saveGroup(group);
    const { errors, restore } = catchErrors();
    const runner = new TaskRunner();
    try {
      const run = new GroupOrchestrator(registry, store, runner).runGroup(group.id);
      await until(() => calls.filter((c) => c === 'run').length === 2);
      await new Promise((r) => setTimeout(r, 500)); // "pre" is spawned and being probed
      const ended = Date.now();
      for (const execution of vscode.tasks.taskExecutions) {
        const def = execution.task.definition as { what?: string; member?: string };
        if (def.what === 'run' && def.member === project.id) {
          execution.terminate(); // the service ends
        }
      }
      await run;
      assert.ok(Date.now() - ended < 5000, `stopped at the service's end, not the probe's 15 s timeout (${Date.now() - ended} ms)`);
      const result = errors.find((message) => message.includes('aborted'));
      assert.ok(result, `the group reported its abort: ${errors.join(' | ')}`);
      assert.match(result, /"svc" was ready, then ended/, 'names the dependency that ended');
      assert.equal(errors.length, 1, `said once: ${errors.join(' | ')}`);
    } finally {
      restore();
      await store.deleteGroup(group.id);
      server.close();
      await until(() => runner.invocations.current(project.id) === undefined && runner.invocations.current(pre.id) === undefined);
    }
  });

  // R72-01 (#061): "pre" runs on its own; the group skips it and probes its HTTP gate (503, never
  // ready). svc, which pre depends on, ends: the group fails on svc at once (R70-02) — and its
  // probe of pre went on until the timeout, with a listener on pre's run. The teardown now ends
  // the group's own wait, and leaves pre running.
  it('R72-01: a group that fails early stops probing a program it skipped, and leaves it running', async () => {
    arm(undefined);
    runMs = 20000;
    rmSync(events, { force: true });
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    let requests = 0;
    const gateServer = http.createServer((_request, response) => {
      requests++;
      response.writeHead(503).end();
    });
    await new Promise<void>((resolve) => gateServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(gateServer.address() as net.AddressInfo).port}/`;
    const group: RunGroup = {
      id: 'group:r72-01',
      name: 'r72-01',
      members: [
        { projectId: project.id, dependsOn: [], readiness: { kind: 'port', port, timeoutMs: 5000 } },
        { projectId: pre.id, dependsOn: [project.id], readiness: { kind: 'http', url, timeoutMs: 15000 } },
      ],
    };
    await store.saveGroup(group);
    const { errors, restore } = catchErrors();
    const runner = new TaskRunner();
    const single = orchestrator(runner);
    try {
      await store.setActiveProject(pre.id);
      void single.run(); // pre runs on its own
      await until(() => runner.invocations.current(pre.id)?.running === true);
      const run = new GroupOrchestrator(registry, store, runner).runGroup(group.id);
      await until(() => requests > 0); // svc is up; the group probes the skipped pre
      for (const execution of vscode.tasks.taskExecutions) {
        const def = execution.task.definition as { what?: string; member?: string };
        if (def.what === 'run' && def.member === project.id) {
          execution.terminate(); // svc ends
        }
      }
      await run;
      assert.match(errors.find((message) => message.includes('aborted')) ?? '', /"svc" was ready, then ended/, errors.join(' | '));
      await new Promise((r) => setTimeout(r, 300)); // a request on its way when the wait ended
      const atEnd = requests;
      await new Promise((r) => setTimeout(r, 1500)); // the probe would have asked again by now
      assert.equal(requests, atEnd, 'the group stopped probing pre');
      const owner = runner.invocations.current(pre.id) as unknown as { running: boolean; idleListeners: Set<unknown> };
      assert.equal(owner?.running, true, 'pre, started on its own, still runs');
      assert.equal(owner.idleListeners.size, 0, "no listener left on pre's run");
    } finally {
      restore();
      await single.stop();
      await store.setActiveProject(project.id);
      await store.deleteGroup(group.id);
      server.close();
      gateServer.close();
      await until(() => runner.invocations.current(project.id) === undefined && runner.invocations.current(pre.id) === undefined);
    }
  });
});
