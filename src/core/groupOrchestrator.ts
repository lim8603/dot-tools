import * as vscode from 'vscode';
import { BUILD_EVENT_TASK_TYPE, describeBuildEventFailure, runBuildEvents, type BuildEventsResult } from './buildEvents';
import { launchDebugSession } from './debugLaunch';
import { DevSwitcherError } from './errors';
import type { Invocation } from './invocationGate';
import { describeReadiness } from './readiness';
import { waitForReadiness } from './readinessProbe';
import { planGroupExecution, validateGroup } from './runGroupPlan';
import { sequenceGroup, type MemberHandle } from './groupSequencer';
import type { AdapterRegistry } from './adapterRegistry';
import type { StateStore } from './stateStore';
import type { TaskRunner } from './taskRunner';
import type { InvocationConfig, LanguageAdapter, ProjectInfo, ReadinessProbe, RunGroup, Selection, StartedTask } from './types';

/** A member that stopped on its way to start because a member it depends on ended. */
const DEPENDENCY_ENDED = 'GROUP_MEMBER_DEPENDENCY_ENDED';

/**
 * GroupOrchestrator — starts and stops run groups (TASK-037, C-6 / MS-013 / ADR-015).
 *
 * A group's members are started in dependency order: planGroupExecution lays them out
 * in layers, and sequenceGroup starts each layer in parallel, advancing only when the
 * whole layer is "ready" (its processes spawned — readiness = process spawn, not exit,
 * ADR-015). Members run only; a member that needs a prior build (runRequiresBuild) is
 * built first via the one-shot TaskRunner.run. Long-lived members are tracked so the
 * group can be torn down (terminate). The per-project lock is reused (TaskRunner), so a
 * project already running individually can't also start inside a group.
 *
 * The definition/trigger UI is TASK-038; this class is the engine it drives.
 */
export class GroupOrchestrator {
  /** groupId -> the still-running started tasks for that group. */
  private readonly running = new Map<string, StartedTask[]>();

  /** groupId -> the start of a group still starting its members: its Stop Group stops the start
   *  too — nothing more starts, and the group reports the stop once (R62-01). */
  private readonly starting = new Map<string, { controller: AbortController; stopped: boolean }>();

  /** projectId -> the readiness of the member a group started for it (its spawn, then its
   *  port/HTTP gate), while that member runs — another group that skips the project waits
   *  for it (R46-02). */
  private readonly readiness = new Map<string, { owner: Invocation; ready: Promise<{ started: boolean }> }>();

  /** Notified when a group starts/stops (or a member exits), so the UI can re-render (TASK-038). */
  private onChange: () => void = () => {};

  constructor(
    private readonly registry: AdapterRegistry,
    private readonly store: StateStore,
    private readonly taskRunner: TaskRunner,
  ) {}

  setOnChange(callback: () => void): void {
    this.onChange = callback;
  }

  isRunning(groupId: string): boolean {
    return this.running.has(groupId);
  }

  /** Group ids with at least one member still running (targets for stopGroup). */
  runningGroupIds(): string[] {
    return [...this.running.keys()];
  }

  /**
   * Command entry point (TASK-038 replaces this with the settings-page trigger + status
   * bar entry): pick a defined group and start it. Shows a hint when none are defined yet.
   */
  async promptRunGroup(): Promise<void> {
    const groups = this.store.getGroups();
    if (groups.length === 0) {
      void vscode.window.showInformationMessage(
        'DevSwitcher: no run groups defined yet. Create one in DevSwitcher settings.',
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      groups.map((group) => ({
        label: group.name,
        description: `${group.members.length} member(s)`,
        id: group.id,
      })),
      { placeHolder: 'Select a run group to start' },
    );
    if (picked) {
      await this.runGroup(picked.id);
    }
  }

  /** Command entry point: pick a running group and stop it. */
  async promptStopGroup(): Promise<void> {
    const running = this.runningGroupIds()
      .map((id) => this.store.getGroup(id))
      .filter((group): group is RunGroup => group !== undefined);
    if (running.length === 0) {
      void vscode.window.showInformationMessage('DevSwitcher: no run group is currently running.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      running.map((group) => ({ label: group.name, id: group.id })),
      { placeHolder: 'Select a running group to stop' },
    );
    if (picked) {
      await this.stopGroup(picked.id);
    }
  }

  /**
   * Unified group menu — the status-bar launcher's entry point (TASK-038). Lists each
   * group as Run (stopped) or Stop (running), plus "Stop all" when more than one runs,
   * so a single icon covers start, stop, and stop-all.
   */
  async promptGroups(): Promise<void> {
    const groups = this.store.getGroups();
    if (groups.length === 0) {
      void vscode.window.showInformationMessage(
        'DevSwitcher: no run groups defined yet. Create one in DevSwitcher settings.',
      );
      return;
    }
    const running = new Set(this.runningGroupIds());
    const items: Array<vscode.QuickPickItem & { act: 'run' | 'stop' | 'stopAll'; groupId?: string }> = [];
    if (running.size > 1) {
      items.push({ label: '$(debug-stop) Stop all running groups', act: 'stopAll' });
    }
    for (const group of groups) {
      if (running.has(group.id)) {
        items.push({ label: `$(debug-stop) Stop "${group.name}"`, description: 'running', act: 'stop', groupId: group.id });
      } else {
        items.push({
          label: `$(run-all) Run "${group.name}"`,
          description: `${group.members.length} member(s)`,
          act: 'run',
          groupId: group.id,
        });
      }
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Run or stop a group' });
    if (!picked) {
      return;
    }
    if (picked.act === 'stopAll') {
      await this.stopAll();
    } else if (picked.act === 'stop' && picked.groupId) {
      await this.stopGroup(picked.groupId);
    } else if (picked.act === 'run' && picked.groupId) {
      await this.runGroup(picked.groupId);
    }
  }

  /** Stop every running group (teardown all). */
  async stopAll(): Promise<void> {
    const ids = this.runningGroupIds();
    // A group still starting says its own stop when its start winds down (R62-01).
    const started = ids.filter((id) => !this.starting.has(id));
    for (const id of ids) {
      this.stopRunning(id); // a group still starting stops its start too (R62-01)
    }
    if (started.length > 0) {
      void vscode.window.showInformationMessage(`DevSwitcher: stopped ${started.length} run group(s).`);
    }
  }

  /**
   * Start a group (C-6). Validates the definition, orders it, then starts members
   * layer by layer, advancing on readiness. Aborts and tears down already-started
   * members if any member fails to start.
   */
  async runGroup(groupId: string): Promise<void> {
    const group = this.store.getGroup(groupId);
    if (!group) {
      void vscode.window.showErrorMessage(`DevSwitcher: run group not found.`);
      return;
    }
    if (this.running.has(groupId)) {
      void vscode.window.showInformationMessage(`DevSwitcher: run group "${group.name}" is already running.`);
      return;
    }
    const problems = validateGroup(group);
    if (problems.length > 0) {
      void vscode.window.showErrorMessage(`DevSwitcher: cannot run "${group.name}" — ${problems[0]}`);
      return;
    }
    // Tasks won't run in an untrusted workspace (the process never starts, so no member
    // would become ready) — guard up front instead of hanging on the first member.
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(`DevSwitcher: trust this workspace to run a group.`);
      return;
    }

    const plan = planGroupExecution(group); // validateGroup already ruled out a cycle
    const tracked: StartedTask[] = [];
    this.running.set(groupId, tracked);
    this.onChange();

    // Cancellation (MS-018 / ADR-018): the progress notification's cancel button aborts a
    // (possibly long) readiness wait; the token drives an AbortSignal threaded into the
    // sequencer and each member's readiness probe.
    const controller = new AbortController();
    const start = { controller, stopped: false };
    this.starting.set(groupId, start);
    const stoppedMembers = new Set<string>(); // members the user stopped (R40-03)
    const untrackedMembers = new Set<string>(); // debug members whose session is not known (R48-01)
    let outcome: Awaited<ReturnType<typeof sequenceGroup>>;
    try {
      outcome = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `DevSwitcher: starting run group "${group.name}"…`,
          cancellable: true,
        },
        (progress, token) => {
          token.onCancellationRequested(() => controller.abort());
          const report = (message: string): void => progress.report({ message });
          return sequenceGroup(
            plan.layers,
            (projectId, dependenciesUp) =>
              this.startMember(projectId, group, tracked, controller.signal, report, stoppedMembers, untrackedMembers, dependenciesUp),
            controller.signal,
            // Only what a member depends on must still be up when it starts (R54-02, ADR-015).
            new Map(group.members.map((m) => [m.projectId, m.dependsOn])),
          );
        },
      );
    } finally {
      this.starting.delete(groupId);
      // A start that is over with nothing of it left running is off the list — on every way
      // out, a throw included (R66-01): prune leaves a starting group listed (R64-01), so an
      // emptied group would otherwise stay "running" and turn its next start away.
      if (tracked.length === 0 && this.running.get(groupId) === tracked) {
        this.running.delete(groupId);
        this.onChange();
      }
    }

    // A member whose debug session cannot be told apart started, but is neither over nor
    // stoppable by the group — the group's result says so, not only "ran" (R48-01), and an
    // aborted group does not claim to have stopped it (R50-04).
    const untrackedNames = [...untrackedMembers].map((id) => `"${this.registry.project(id)?.name ?? id}"`);

    if (outcome.aborted) {
      // sequenceGroup already terminated the members it started; drop the group entry
      // (the terminated tasks' done handlers also prune, but be explicit for state). An empty
      // group the start's end already dropped is not reported twice (R68-02).
      if (this.running.get(groupId) === tracked) {
        this.running.delete(groupId);
        this.onChange();
      }
      const stopped =
        untrackedNames.length === 0
          ? 'started members were stopped'
          : `started members were stopped, except ${untrackedNames.join(', ')} — its debug session could not be tracked; stop it in the debugger`;
      if (start.stopped) {
        // Stop Group while it started (R62-01): the user's stop, said once — not a cancel or
        // a failure, and not "started".
        if (untrackedNames.length === 0) {
          void vscode.window.showInformationMessage(`DevSwitcher: stopped run group "${group.name}".`);
        } else {
          void vscode.window.showWarningMessage(`DevSwitcher: stopped run group "${group.name}" — ${stopped}.`);
        }
      } else if (controller.signal.aborted) {
        void vscode.window.showWarningMessage(`DevSwitcher: run group "${group.name}" cancelled — ${stopped}.`);
      } else if (outcome.failed !== undefined && stoppedMembers.has(outcome.failed)) {
        // The user's Stop on one member is a stop, not a failure (R40-03).
        const stoppedName = this.registry.project(outcome.failed)?.name ?? outcome.failed;
        void vscode.window.showWarningMessage(
          `DevSwitcher: run group "${group.name}" stopped — "${stoppedName}" was stopped; ${stopped}.`,
        );
      } else {
        // Name the member that failed/timed out its readiness gate, so the fix is obvious.
        const failedName = outcome.failed ? this.registry.project(outcome.failed)?.name ?? outcome.failed : undefined;
        const why = failedName === undefined
          ? ''
          : outcome.ended === true
            ? ` — "${failedName}" was ready, then ended while the group was still starting`
            : ` — "${failedName}" did not become ready`;
        void vscode.window.showErrorMessage(`DevSwitcher: run group "${group.name}" aborted${why}; ${stopped}.`);
      }
      return;
    }

    const say = (message: string): void => {
      if (untrackedNames.length > 0) {
        void vscode.window.showWarningMessage(
          `${message}; ${untrackedNames.join(', ')} could not be tracked — Stop Group cannot stop its debug session.`,
        );
      } else {
        void vscode.window.showInformationMessage(`${message}.`);
      }
    };

    if (tracked.length === 0) {
      // Every member exited as soon as it started (all one-shot) — nothing left running; the
      // start's end already took the group off the list (R66-01), and said so once (R68-02).
      say(`DevSwitcher: run group "${group.name}" ran ${outcome.started.length} member(s)`);
      return;
    }

    say(`DevSwitcher: run group "${group.name}" started ${outcome.started.length} member(s)`);
  }

  /**
   * Stop a running group by terminating its still-running members (teardown). A group still
   * starting stops its start as well (R62-01): no member starts after the stop — one still
   * preparing included — and the start reports the stop, once, when it has wound down.
   */
  async stopGroup(groupId: string): Promise<void> {
    const group = this.store.getGroup(groupId);
    const tracked = this.running.get(groupId);
    const start = this.starting.get(groupId);
    if (!start && (!tracked || tracked.length === 0)) {
      void vscode.window.showInformationMessage(`DevSwitcher: run group "${group?.name ?? groupId}" is not running.`);
      return;
    }
    this.stopRunning(groupId);
    if (!start) {
      void vscode.window.showInformationMessage(`DevSwitcher: stopped run group "${group?.name ?? groupId}".`);
    }
  }

  /** Stop a group's start, if it is still starting, and its started members (R62-01). */
  private stopRunning(groupId: string): void {
    const start = this.starting.get(groupId);
    if (start) {
      start.stopped = true;
      start.controller.abort();
    }
    // Terminate in reverse start order; each termination prunes itself via its done handler.
    for (const task of [...(this.running.get(groupId) ?? [])].reverse()) {
      task.terminate();
    }
  }

  /**
   * Start one member: resolve project + adapter, guard required chips, prepare + build
   * if needed, then start the long-lived run task. The started task is tracked (and
   * pruned when it exits) so the group can be torn down. A failure surfaces its reason
   * and throws so sequenceGroup aborts + tears down. When the member declares a readiness
   * gate (MS-018 / ADR-018), its `ready` waits for the port/HTTP probe (honouring `signal`)
   * before reporting ready, so dependents start only once the service actually responds.
   * `dependenciesUp` (from the sequencer) says whether what the member depends on still runs:
   * asked before every step that starts something, so a member whose dependency ended while it
   * prepared starts nothing more (R58-01 follow-up).
   */
  private async startMember(
    projectId: string,
    group: RunGroup,
    tracked: StartedTask[],
    signal: AbortSignal,
    report: (message: string) => void,
    stoppedMembers?: Set<string>,
    untrackedMembers?: Set<string>,
    dependenciesUp: () => boolean = () => true,
  ): Promise<MemberHandle> {
    // The project's program is already running — an individual Run or Debug, or another
    // group's member. Treat it as ready and don't start or track it: the dependency chain
    // proceeds and teardown won't stop what this group didn't launch (ADR-015 skip
    // semantics). Only a running program counts: a Build, a Clean, a preparation or a
    // post-build holding the project is not a service to depend on (R40-04 — those used to
    // be skipped as "ready" too), so the member stops as busy below.
    //
    // Skipped is not unchecked (R46-02): the member is ready for this group once the group
    // that started it found it ready — its own port/HTTP gate may still be waiting — and
    // then once this group's own gate for it passes. A program started on its own (a Run, a
    // Debug) has no such gate; its spawn is the readiness. Each answer counts only while the
    // run it was about still runs (R48-03): a program that ended while this group waited is
    // not ready, however late a probe of it succeeds. Its end also stops this group's own
    // probe of it at once, and a skipped program that ends after it answered ready, while
    // its layer still waits on a sibling, is not ready either (R50-03).
    //
    // The group's teardown leaves the program alone but ends the group's own wait on it
    // (R72-01): a group that failed early — on a dependency that ended (R70-02) — must not go on
    // probing a program it did not start until the probe's timeout.
    const running = this.taskRunner.invocations.current(projectId);
    if (running?.running === true) {
      const owner = running;
      const alive = (): boolean => this.taskRunner.invocations.current(projectId) === owner && owner.running;
      const wait = linkedAbort(signal);
      const entry = this.readiness.get(projectId);
      const prior = untilAborted(entry?.owner === owner ? entry.ready : Promise.resolve({ started: true }), wait.signal)
        .then((result) => (result.started && !alive() ? { started: false } : result));
      const gate = group.members.find((m) => m.projectId === projectId)?.readiness;
      const name = this.registry.project(projectId)?.name ?? projectId;
      return {
        ready: this.gateReadiness(prior, gate, name, wait.signal, report, { alive, onEnd: (listener) => owner.onIdle(listener) }),
        stillReady: alive,
        onEnd: (listener) => owner.onIdle(listener), // R70-02
        terminate: () => wait.abort(), // the group's wait only, not the program (R72-01)
      };
    }
    // One action per project, shared with the single-project commands through the TaskRunner
    // (R38-03): a member does not prepare a project another action holds, and a Stop on the
    // project reaches this member's own invocation. Held until everything the member started
    // is over — its run task and the post-build after it, or its debug session (R40-05 ·
    // R40-06); a debug session has no task lock to cover it.
    let invocation: Invocation | undefined;
    let handedOver = false; // the run task / debug session now owns the release
    try {
      const project = this.registry.project(projectId);
      if (!project) {
        throw new DevSwitcherError('GROUP_MEMBER_MISSING', `${projectId} is not a project in this workspace.`);
      }
      invocation = this.taskRunner.isRunning(projectId) ? undefined : this.taskRunner.invocations.claim(projectId, 'group');
      if (!invocation) {
        throw new DevSwitcherError('GROUP_MEMBER_BUSY', `${project.name} is busy with another action — wait for it, or stop it, and start the group again.`);
      }
      const own = invocation;
      const adapter = this.registry.adapterFor(project);
      if (!adapter) {
        throw new DevSwitcherError('GROUP_MEMBER_NO_ADAPTER', `No adapter for ${project.name}.`);
      }
      // Seed defaultable chips (e.g. node Script → 'start', profile → 'dev') the way
      // activation does, so a member that was never the active project still runs; then
      // block only on a required chip that has no default (genuinely ambiguous).
      await this.seedMemberDefaults(project, adapter);
      await this.assertConfigured(project, adapter);

      const selection = this.store.getSelection(projectId);
      const config = this.activeConfig(project);
      const member = group.members.find((m) => m.projectId === projectId);
      const launchDebug = member?.debug === true;

      // A cancelled start begins nothing more: checked before every step that starts
      // something (pre-build, build, post-build, the run task, the debugger) — not only
      // before the last one, since each await in between can see the cancel (R34-03 · R36-04).
      // A Stop on the project counts the same as the group's cancel (R38-03). A member whose
      // dependency ended meanwhile starts nothing more either (R58-01 follow-up): the group
      // fails on that dependency, so the member says nothing of its own.
      //
      // A step that failed on its own fails the member with its own error, though a dependency
      // ended while it ran (R70-01): the dependency's end stops nothing that runs, so the
      // failure is the member's. Only a cancel or a Stop — which does end the running step —
      // turns a failure into "cancelled".
      const cancelled = (): boolean => signal.aborted || own.stopped;
      const stopIfCancelled = (): void => {
        if (cancelled()) {
          throw new DevSwitcherError('GROUP_CANCELLED', `${project.name}: run group start cancelled.`);
        }
      };
      const goOn = (): void => {
        stopIfCancelled();
        if (!dependenciesUp()) {
          throw new DevSwitcherError(DEPENDENCY_ENDED, `${project.name}: a member it depends on ended before it started.`);
        }
      };
      const halted = (): boolean => cancelled() || !dependenciesUp(); // between build-event commands
      // A build-event phase that did not succeed: halted (between its commands, R38-02), or a
      // command that failed — its own failure unless the cancel ended it (R70-01).
      const phaseFailed = (phase: 'pre' | 'post', result: Exclude<BuildEventsResult, { ok: true }>): never => {
        if (result.cancelled === true) {
          goOn(); // says why: the cancel, or the dependency that ended
          throw new DevSwitcherError('GROUP_CANCELLED', `${project.name}: run group start cancelled.`);
        }
        throw new DevSwitcherError('GROUP_MEMBER_BUILD_FAILED', `${project.name}: ${describeBuildEventFailure(phase, result)}`);
      };

      // Stopped or cancelled while the defaults were seeded: no preparation starts (R40-02).
      goOn();
      // Two-stage adapters (CMake) configure with the overlay first (§7.4 / ADR-014).
      await adapter.prepareInvocation?.(project, selection, config);
      // The check may configure again (CMake, when its cache was dropped meanwhile): not for a
      // member already cancelled or whose dependency ended while it prepared (R70-03).
      goOn();
      // Adapter veto (ADR-019) — e.g. a CMake library target can be built but never
      // run/debugged; failing fast here names the member instead of a dead run task.
      const blocked = await adapter.validateAction?.(launchDebug ? 'debug' : 'run', project, selection, config);
      if (blocked) {
        throw new DevSwitcherError('GROUP_MEMBER_BLOCKED', `${project.name}: ${blocked}`);
      }
      goOn();
      // Pre-build commands run first, as for an individual Run/Debug (R-5) — a member
      // whose code generation lives there would otherwise start stale.
      const pre = await runBuildEvents(this.taskRunner, project, config.preBuild, 'pre', halted, cancelled);
      if (!pre.ok) {
        phaseFailed('pre', pre);
      }
      // Compiled members build a runnable/debuggable artifact first; a build failure
      // aborts this member (and therefore its dependents). Run members build when the
      // run executes a pre-built artifact (CMake); debug members follow the debug rule
      // (every build-capable adapter except Node's debugRequiresBuild:false, ADR-016).
      const needsBuild = launchDebug
        ? adapter.actions.build && adapter.actions.debugRequiresBuild !== false
        : adapter.actions.runRequiresBuild === true;
      if (needsBuild) {
        goOn();
        const build = await this.taskRunner.run(adapter.createBuildTask(project, selection, config), projectId);
        stopIfCancelled(); // a build stopped by the cancel reports as cancelled, not failed
        if (!build.succeeded) {
          throw new DevSwitcherError(
            'GROUP_MEMBER_BUILD_FAILED',
            `build failed for ${project.name} (exit ${build.exitCode ?? 'unknown'}).`,
          );
        }
        goOn(); // built — but nothing more starts once a dependency has ended
      }

      // A debug member's post-build follows its build, before the debugger starts.
      if (launchDebug && needsBuild) {
        goOn();
        const post = await runBuildEvents(this.taskRunner, project, config.postBuild, 'post', halted, cancelled);
        if (!post.ok) {
          phaseFailed('post', post);
        }
      }
      if (!launchDebug) {
        goOn(); // no path lookup for a member already cancelled (R38-02)
        // The run path as the member's build left it (VS TargetPath, R32-02/03) — looked up
        // asynchronously, as for an individual Run; a failure names the member.
        try {
          await adapter.prepareRun?.(project, selection, config);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new DevSwitcherError('GROUP_MEMBER_BLOCKED', `${project.name}: ${message}`);
        }
      }
      goOn();
      const startedTask = launchDebug
        ? await this.startDebugMember(project, adapter, selection, config, goOn)
        : await this.taskRunner.start(adapter.createRunTask(project, selection, config), projectId);
      // The group's own handle on the program: a teardown (the group's Stop / Stop All, or a
      // failed start) marks it, so a program the group stopped gets no post-build even when
      // it exits with 0 (R44-04).
      let stoppedByGroup = false;
      const handle: StartedTask = {
        lockKey: startedTask.lockKey,
        ready: startedTask.ready,
        done: startedTask.done,
        isRunning: () => startedTask.isRunning(),
        terminate: () => {
          stoppedByGroup = true;
          startedTask.terminate();
          // The program may be over and its post-build running: the group's Stop ends that
          // too (R44-04) — the member stays in the group until its post-build is over. Only
          // while the member still holds the project (R48-02): a teardown can reach this
          // handle long after, when the post-build running is another action's.
          if (this.taskRunner.invocations.current(projectId) === own) {
            terminateBuildEvents(projectId, 'post');
          }
        },
      };
      // A debug session that cannot be told apart (R48-01): nothing to track or stop — the
      // group reports it as untracked instead of counting it as run.
      if (startedTask.untracked === true) {
        untrackedMembers?.add(projectId);
      } else {
        tracked.push(handle);
      }
      // The member keeps the project until the program — and a run member's post-build after
      // it — is over (R40-05 · R40-06), so nothing else starts on the project in between.
      // It reports the program as running only while it runs (R44-02 · R44-05): from the
      // spawn, not the request, to the exit, read from the task or session itself — another
      // group skips it as ready only then, and finds it busy before the spawn, in the very
      // event that ends it, and during the post-build.
      handedOver = true;
      own.markRunning(() => startedTask.isRunning());
      // A probe that passes after the program ended is not a ready member (R48-03); its end
      // also stops the probe, rather than waiting out the timeout.
      // (An untracked session's end is not known: its probe alone answers.)
      const live =
        startedTask.untracked === true
          ? undefined
          : { alive: () => startedTask.isRunning(), onEnd: (listener: () => void) => own.onIdle(listener) };
      // The teardown ends this wait too (R72-01): the program's end stops it already, but a
      // debug session that cannot be told apart is not stopped, and its probe would go on.
      const wait = linkedAbort(signal);
      const gated = this.gateReadiness(startedTask.ready, member?.readiness, project.name, wait.signal, report, live);
      // What another group that skips it waits for (R46-02) — this run's answer only (R48-03).
      const entry = { owner: own, ready: gated };
      this.readiness.set(projectId, entry);
      void (async () => {
        try {
          const result = await startedTask.done;
          own.markIdle();
          // A run member's post-build runs after it exits successfully, as an individual
          // Run's — still under the member's claim, so no new action interleaves with it.
          const wanted = !launchDebug && result.succeeded && !stoppedByGroup && !own.stopped;
          if (wanted && (config.postBuild ?? []).length > 0) {
            const post = await runBuildEvents(this.taskRunner, project, config.postBuild, 'post', () => own.stopped || stoppedByGroup);
            if (!post.ok && post.cancelled !== true) {
              void vscode.window.showErrorMessage(`DevSwitcher: ${project.name}: ${describeBuildEventFailure('post', post)}`);
            }
          }
        } finally {
          if (this.readiness.get(projectId) === entry) {
            this.readiness.delete(projectId);
          }
          own.release();
          // Out of the group once everything it started is over — the program and the
          // post-build after it (R44-04): until then the group's Stop still reaches it.
          if (startedTask.untracked !== true) {
            this.prune(group.id, tracked, handle);
          }
        }
      })();

      return {
        ready: gated,
        // A gated member is a service its dependents need up (R48-03): one that ended while a
        // sibling was still coming up is not ready when its layer is judged (R50-03). A member
        // without a gate may be one-shot — its spawn stays its readiness (ADR-015).
        stillReady: member?.readiness !== undefined && live !== undefined ? live.alive : undefined,
        // Its end, for a layer still waiting on its dependents' probes (R70-02).
        onEnd: member?.readiness !== undefined && live !== undefined ? live.onEnd : undefined,
        terminate: () => {
          wait.abort();
          handle.terminate();
        },
      };
    } catch (error) {
      // A member the user stopped (Stop on the active project) is reported by runGroup as a
      // stop, not as a member that failed to become ready (R40-03).
      if (invocation?.stopped === true) {
        stoppedMembers?.add(projectId);
      }
      // A cancel is the user's own doing — runGroup reports it once; no error per member. A
      // dependency that ended is reported by runGroup too, naming it (R58-01 follow-up).
      const dependencyEnded = error instanceof DevSwitcherError && error.code === DEPENDENCY_ENDED;
      if (!signal.aborted && invocation?.stopped !== true && !dependencyEnded) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`DevSwitcher: ${message}`);
      }
      throw error;
    } finally {
      if (!handedOver) {
        invocation?.release();
      }
    }
  }

  /** Launch a member under the debugger (MS-021 / ADR-020) — the shared launcher, so the
   *  session has the StartedTask shape a run member's task has (tracking, pruning,
   *  teardown) and its end releases the member's claim (R40-05). */
  private async startDebugMember(
    project: ProjectInfo,
    adapter: LanguageAdapter,
    selection: Selection,
    config: InvocationConfig,
    goOn: () => void,
  ): Promise<StartedTask> {
    const debugConfig = await adapter.createDebugConfig(project, selection, config);
    goOn(); // cancelled while the debugger and the executable were resolved (R36-04)
    const launched = await launchDebugSession(project, debugConfig);
    if (!launched) {
      throw new DevSwitcherError('GROUP_MEMBER_DEBUG_FAILED', `debugger failed to start for ${project.name}.`);
    }
    return launched;
  }

  /**
   * Extend a member's process-spawn readiness with its optional port/HTTP probe (MS-018 /
   * ADR-018). No probe → the spawn signal is the readiness. With a probe, once the process
   * has spawned it waits for the port to open / HTTP status to match within the timeout;
   * a timeout (or cancel via `signal`) resolves `started:false` so the group aborts + tears
   * down. If the process never spawned (started:false) the probe is skipped.
   *
   * `live` ties the probe to the run it is about (R48-03): a probe that passes once the
   * program is gone (`alive()` false) is not ready, and the program's end (`onEnd`) stops the
   * probe at once instead of letting it wait out its timeout. The probe stops listening for
   * that end as soon as it is over itself (R52-03): many checks of one long-lived program
   * must not each stay attached until the program ends.
   */
  private async gateReadiness(
    spawn: Promise<{ started: boolean }>,
    readiness: ReadinessProbe | undefined,
    projectName: string,
    signal: AbortSignal,
    report: (message: string) => void,
    live?: { alive: () => boolean; onEnd?: (listener: () => void) => () => void },
  ): Promise<{ started: boolean }> {
    const spawned = await spawn;
    if (!spawned.started || !readiness) {
      return spawned;
    }
    report(`waiting for ${projectName} (${describeReadiness(readiness)})…`);
    const probe = new AbortController();
    const stop = (): void => probe.abort();
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) {
      probe.abort();
    }
    const stopListening = live?.onEnd?.(stop);
    try {
      const { ready } = await waitForReadiness(readiness, probe.signal);
      return { started: ready && (live?.alive() ?? true) };
    } finally {
      signal.removeEventListener('abort', stop);
      stopListening?.();
    }
  }

  /** Remove a finished member; when a group has no members left, drop it from `running`. */
  private prune(groupId: string, tracked: StartedTask[], task: StartedTask): void {
    const index = tracked.indexOf(task);
    if (index >= 0) {
      tracked.splice(index, 1);
    }
    // A group still starting stays listed though its members so far are over (R64-01): its
    // next member is on the way, and Stop Group / Stop All must still reach the start — and a
    // second start of the same group must still be turned away. runGroup drops it when the
    // start is over.
    if (tracked.length === 0 && this.running.get(groupId) === tracked && !this.starting.has(groupId)) {
      this.running.delete(groupId);
    }
    this.onChange();
  }

  /**
   * Seed a member's unset chips from their defaultValue before a group run, mirroring the
   * orchestrator's applyDefaults for the activation path. A group member may never have been
   * the active project, so without this its defaultable chips (node Script → 'start',
   * profile → 'dev', a sole build target …) stay unset and assertConfigured would block a
   * run that an individual Run would have seeded and allowed. Only genuinely-required chips
   * with no default remain for assertConfigured to catch.
   */
  private async seedMemberDefaults(project: ProjectInfo, adapter: LanguageAdapter): Promise<void> {
    for (const chip of adapter.chips) {
      if (chip.appliesTo && !(await chip.appliesTo(project))) {
        continue; // a chip this project doesn't show (e.g. profile under a CMake preset)
      }
      if (!chip.defaultValue || this.store.getValue(project.id, chip.id) !== undefined) {
        continue;
      }
      try {
        // Chip context (ADR-024): a CMake member lists the tree its own build will use.
        const value = await chip.defaultValue(project, {
          selection: this.store.getSelection(project.id),
          config: this.activeConfig(project),
        });
        if (value !== undefined) {
          await this.store.setValue(project.id, chip.id, value);
        }
      } catch {
        // default unavailable (metadata/toolchain) — assertConfigured surfaces it if required
      }
    }
  }

  /** E4-style guard: a required (and applicable) chip must be set before a group run —
   *  a group can't stop to prompt mid-launch, so fail fast pointing at the fix. */
  private async assertConfigured(project: ProjectInfo, adapter: LanguageAdapter): Promise<void> {
    for (const chip of adapter.chips) {
      if (!chip.required) {
        continue;
      }
      if (chip.appliesTo && !(await chip.appliesTo(project))) {
        continue; // a required chip that doesn't apply to this project (e.g. CMake Preset) doesn't block
      }
      if (this.store.getValue(project.id, chip.id) === undefined) {
        throw new DevSwitcherError(
          'GROUP_MEMBER_UNCONFIGURED',
          `${project.name} needs its "${chip.label}" selected before it can run in a group.`,
        );
      }
    }
  }

  /** The invocation overlay for the active (project × profile) (ADR-011), mirroring Orchestrator. */
  private activeConfig(project: ProjectInfo): InvocationConfig {
    const profile = this.store.getValue(project.id, 'profile');
    return this.store.getInvocation(project.id, typeof profile === 'string' ? profile : 'dev');
  }
}

/** A wait of the group's own on one member (R72-01): it ends with the group's cancel, or alone
 *  when the group tears the member down. */
function linkedAbort(parent: AbortSignal): AbortController {
  const controller = new AbortController();
  if (parent.aborted) {
    controller.abort();
  } else {
    parent.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller;
}

/** `promise`, or not-started as soon as `signal` aborts — a cancelled group stops waiting
 *  for another group's readiness (R46-02). */
function untilAborted(promise: Promise<{ started: boolean }>, signal: AbortSignal): Promise<{ started: boolean }> {
  if (signal.aborted) {
    return Promise.resolve({ started: false });
  }
  return new Promise((resolve) => {
    const onAbort = (): void => resolve({ started: false });
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then((result) => {
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    });
  });
}

/** End the project's running build-event commands of one phase (R44-04). The member holds
 *  the project through them, so they can only be the member's own. */
function terminateBuildEvents(projectId: string, phase: 'pre' | 'post'): void {
  for (const execution of vscode.tasks.taskExecutions) {
    const def = execution.task.definition as { type?: string; projectId?: string; phase?: string };
    if (def.type === BUILD_EVENT_TASK_TYPE && def.projectId === projectId && def.phase === phase) {
      execution.terminate();
    }
  }
}
