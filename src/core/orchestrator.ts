import { dirname, join, sep } from 'node:path';
import * as vscode from 'vscode';
import type { AdapterRegistry } from './adapterRegistry';
import type { StateStore } from './stateStore';
import type { Invocation } from './invocationGate';
import { launchDebugSession, launchedProjectOf } from './debugLaunch';
import type { TaskRunner } from './taskRunner';
import type { BuildTreeDir, ChipValue, CleanScope, DiagnosticItem, DiagnosticResolution, InvocationConfig, LanguageAdapter, NewProjectTarget, ProjectFile, ProjectInfo, Selection, TaskResult } from './types';
import type { StatusBarController } from '../ui/statusBar';
import { orderByHierarchy, visibleInSwitcher } from './projectTree';
import { pickChipValue } from '../ui/picks';
import { pickDiagnostic } from '../ui/doctorPick';
import { runNewProjectWizard } from '../ui/newProjectWizard';
import { ensureExtension } from './ensureExtension';
import {
  buildProfileExport,
  importedBuildCommands,
  mergeImport,
  parseProfileExport,
  withoutBuildCommands,
  type ImportedBuildCommand,
} from './profileExport';
import { buildDiagnostics, worstStatus } from './diagnostics';
import { BUILD_EVENT_TASK_TYPE, describeBuildEventFailure, runBuildEvents, type BuildEventPhase } from './buildEvents';
import {
  buildDeletionItems,
  classifyDeletions,
  describeDeletionTitle,
  describeRefusals,
  displayPath,
} from './cleanPlan';

/** Default filename offered by the export/import dialogs (F12). */
const DEFAULT_PROFILE_FILE = 'devswitcher.profile.json';

/**
 * Whether Delete Build Tree asks before it deletes. On by default, like VS Code's own
 * `explorer.confirmDelete`: the guards in cleanPlan decide what *may* go, but only the
 * user knows whether a configured tree is one they still want.
 */
function confirmBeforeDelete(): boolean {
  return vscode.workspace.getConfiguration('devSwitcher').get<boolean>('confirmDeleteBuildTree', true);
}

/**
 * Orchestrator — active-context owner and command handler (상세설계서 §3.1).
 *
 * Wires the data layer (AdapterRegistry, StateStore) to the UI (StatusBarController)
 * and the TaskRunner, enforcing the one-way dependency UI → Orchestrator → Adapter
 * (INV-2). build()/run() execute real cargo tasks (TASK-010); debug() lands in TASK-011.
 */
export class Orchestrator {
  /** Notified after any state change so open views (settings page) can re-sync. */
  private viewSync: () => void = () => {};

  /** Latest Doctor diagnostics — computed on initialize and after each Doctor fix (F19). */
  private diagnostics: DiagnosticItem[] = [];

  /** Chip ids hidden for the active project (TASK-041) — resolved from each chip's
   *  `appliesTo` predicate in renderActive and reused by the inline renders below. */
  private hiddenChips: ReadonlySet<string> = new Set();

  /** projectIds the user just stopped (devSwitcher.stop) — so runCargoTask reports the
   *  terminated task as a stop, not a failure (no error toast). Cleared after the run settles. */
  /** Increments per renderActive; a render overtaken by a newer one stops painting. */
  private renderGeneration = 0;

  /** Our live debug sessions (session.id → the project it debugs). Tracked from the
   *  debug start/end events (wired in extension.ts) because `vscode.debug.activeDebugSession`
   *  is stale in the terminate event, so polling it would leave the Stop button stuck on. */
  private readonly debugSessions = new Map<string, { session: vscode.DebugSession; projectId: string }>();

  /** Who a tracked session belongs to, asked when it matters (R48-04): the launch that took
   *  it, once it has — the start event that recorded `projectId` can come before the launch
   *  takes an untagged session, and named a same-named project in another folder. */
  private debugSessionOwner(entry: { session: vscode.DebugSession; projectId: string }): string {
    return launchedProjectOf(entry.session) ?? entry.projectId;
  }

  constructor(
    private readonly registry: AdapterRegistry,
    private readonly store: StateStore,
    private readonly statusBar: StatusBarController,
    private readonly taskRunner: TaskRunner,
  ) {}

  /** Register a view-sync callback (e.g. the settings page) invoked on every re-render. */
  setViewSync(callback: () => void): void {
    this.viewSync = callback;
  }

  /** First activation: scan, reconcile stored state, render, then check the toolchain (E1). */
  async initialize(): Promise<void> {
    await this.refresh();
    await this.refreshDiagnostics();
  }

  /**
   * Run every present adapter's checks (F19, §13.5), classify them (core/diagnostics),
   * and drive the E1 toolchain warning chip from the worst status. Uses detectAdapters
   * (not scan) so a present Cargo.toml with a missing cargo still reports E1. Stub
   * adapters contribute nothing (they return []).
   */
  async refreshDiagnostics(): Promise<void> {
    const adapters = await this.registry.detectAdapters();
    const probeLists = await Promise.all(adapters.map((a) => a.collectDiagnostics()));
    this.diagnostics = buildDiagnostics(probeLists.flat());
    this.statusBar.setToolchainWarning(worstStatus(this.diagnostics) === 'error');
  }

  /**
   * Doctor (§13.5): show the diagnostics QuickPick and resolve the picked item. Entry
   * points: command palette, E1 chip, on-demand install cancel. After a resolution we
   * rescan + re-check so a freshly installed tool/extension clears its warning.
   */
  async doctor(): Promise<void> {
    await this.refreshDiagnostics();
    if (this.diagnostics.length === 0) {
      void vscode.window.showInformationMessage('DevSwitcher: no environment checks for this workspace.');
      return;
    }
    const picked = await pickDiagnostic(this.diagnostics);
    if (!picked?.resolution) {
      return; // cancelled, or an ok item with nothing to fix
    }
    await this.resolveDiagnostic(picked.resolution);
    await this.refresh();
    await this.refreshDiagnostics();
  }

  /** Carry out one diagnostic resolution (§13.2 automation tiers). */
  private async resolveDiagnostic(resolution: DiagnosticResolution): Promise<void> {
    switch (resolution.kind) {
      case 'installExtension':
        await ensureExtension(resolution.extensionId, `DevSwitcher: install ${resolution.extensionId}?`);
        break;
      case 'openUrl':
        await vscode.env.openExternal(vscode.Uri.parse(resolution.url));
        break;
      case 'runCommand': {
        const terminal = vscode.window.createTerminal('DevSwitcher Doctor');
        terminal.show();
        terminal.sendText([resolution.command, ...resolution.args].join(' '));
        break;
      }
      case 'installTarget':
        // Handled by the Architecture chip's install flow (TASK-018); point the user there.
        void vscode.window.showInformationMessage(
          `DevSwitcher: pick target ${resolution.triple} from the Architecture chip to install it.`,
        );
        break;
    }
  }

  /**
   * Manual Rescan (command palette) — force a fresh detection when the ManifestWatcher
   * missed a change: a project folder moved/renamed, files changed outside the editor, or
   * a VCS checkout. Invalidates every adapter's cache so metadata is re-read, re-scans +
   * reconciles, re-checks the toolchain, then reports the new count.
   */
  async rescan(): Promise<void> {
    this.registry.invalidateAll();
    await this.refresh();
    await this.refreshDiagnostics();
    const count = this.registry.getProjects().length;
    void vscode.window.showInformationMessage(`DevSwitcher: rescanned — ${count} project(s) found.`);
  }

  /**
   * A watched manifest (or watch-only input such as CMakePresets.json) changed on disk
   * (F17, debounced by ManifestWatcher). The adapters' metadata caches are stale — a new
   * `[[bin]]`, feature, target framework or preset would otherwise stay invisible until a
   * manual Rescan — so drop them before re-scanning. The watcher does not say which file
   * changed, so every adapter's cache goes; the debounce keeps that to one re-read per burst.
   */
  async manifestChanged(): Promise<void> {
    this.registry.invalidateAll();
    await this.refresh();
  }

  /** Rescan and re-render — invoked on activation and after a manifest change. */
  async refresh(): Promise<void> {
    const projects = await this.registry.scan();
    // Scope the DevSwitcher keybindings (ADR-017): they only fire when a project is present,
    // so the Ctrl+Alt+* defaults stay inert (no conflict) in workspaces with no DevSwitcher project.
    void vscode.commands.executeCommand('setContext', 'devSwitcher.hasProjects', projects.length > 0);
    // Ids follow single/multi-root naming (ADR-025): carry stored state over to the new id
    // before reconcile, which would otherwise drop what it cannot find.
    await this.store.migrateProjectIds(
      projects.map((p) => ({ id: p.id, folderName: p.workspaceFolder.name, folderIndex: p.workspaceFolder.index })),
    );
    const { valid, aliases } = await this.gatherValidItems(projects);
    const removed = await this.store.reconcile(
      projects.map((p) => p.id),
      valid,
      aliases,
    );
    if (removed.length > 0) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: reset ${removed.length} selection(s) no longer valid in the manifest.`,
      );
    }
    await this.renderActive();
  }

  async switchProject(): Promise<void> {
    // Hierarchical list (ADR-019): sub-projects indent under their parent; library-only
    // sub-projects can be hidden via the show-libraries preference (General tab).
    const show = vscode.workspace.getConfiguration('devSwitcher').get<boolean>('projects.showLibraries', true);
    const projects = orderByHierarchy(this.registry.getProjects()).filter((p) => visibleInSwitcher(p, show));
    if (projects.length === 0) {
      return;
    }
    const picked = await vscode.window.showQuickPick(
      projects.map((p) => ({
        label: p.parentId !== undefined ? `    ↳ ${p.name}` : p.name,
        description: p.library === true ? `${p.id} · library` : p.id,
        projectId: p.id,
      })),
      { placeHolder: 'Select active project' },
    );
    if (!picked) {
      return;
    }
    await this.store.setActiveProject(picked.projectId);
    await this.renderActive();
  }

  async pickChip(chipId: string | undefined): Promise<void> {
    const context = this.activeContext();
    if (!context || chipId === undefined) {
      return;
    }
    const { project, adapter } = context;
    const chip = adapter.chips.find((c) => c.id === chipId);
    if (!chip) {
      return;
    }
    // Multi-select applies live as boxes are toggled (no separate confirm); the chip
    // re-renders on each change. Single-select stays commit-on-pick.
    const onLiveChange = chip.multiSelect
      ? (live: ChipValue): void => {
          void this.store
            .setValue(project.id, chipId, live)
            .then(() => this.renderBar(adapter, project));
        }
      : undefined;
    const value = await pickChipValue(
      chip,
      project,
      this.store.getValue(project.id, chipId),
      onLiveChange,
      this.chipContext(project),
    );
    if (value === undefined) {
      return; // cancelled (single-select Escape; multi-select always returns a set)
    }
    // The clear sentinel (e.g. architecture 'Host default') removes the value → unset.
    if (chip.clearValueId !== undefined && value === chip.clearValueId) {
      await this.store.clearValue(project.id, chipId);
      this.renderBar(adapter, project);
      return;
    }
    // Post-pick hook (e.g. rustup target add for a not-installed target, §13.4);
    // false = install declined/failed, so the pick is not stored.
    if (chip.onPick && !(await chip.onPick(project, value))) {
      return;
    }
    await this.store.setValue(project.id, chipId, value);
    this.renderBar(adapter, project);
  }

  /**
   * Keyboard entry point (Ctrl+Alt+T, MS-021): open the active project's "what runs"
   * chip — `target` on five adapters, Node's `script` — honouring per-project chip
   * visibility. No matching chip (or no active project) is a silent no-op, like the
   * other chip shortcuts.
   */
  async pickTarget(): Promise<void> {
    const context = this.activeContext();
    if (!context) {
      return;
    }
    const chip =
      context.adapter.chips.find((c) => c.id === 'target') ??
      context.adapter.chips.find((c) => c.id === 'script');
    if (chip && !this.hiddenChips.has(chip.id)) {
      await this.pickChip(chip.id);
    }
  }

  async build(): Promise<void> {
    const context = this.activeContext();
    if (context && context.adapter.actions.build) {
      await this.runCargoTask(context.project, context.adapter, 'build');
    }
  }

  async run(): Promise<void> {
    const context = this.activeContext();
    if (context) {
      await this.runCargoTask(context.project, context.adapter, 'run');
    }
  }

  /**
   * Clean the active project's build output (B-4) — Visual Studio's "Clean Solution".
   *
   * Note what this flow does *not* do: it never calls `prepareInvocation`. For CMake that
   * is the configure step, and configuring a project the user asked to *clean* would
   * re-create the very build tree v1.2.1 stopped us from writing. An adapter with nothing
   * to clean says so by returning no task, and we tell the user rather than making one.
   */
  async clean(): Promise<void> {
    const context = this.activeContext();
    if (!context) {
      return;
    }
    const { project, adapter } = context;
    if (!adapter.actions.clean || !adapter.createCleanTask || !adapter.cleanScopes) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: ${adapter.displayName} has no clean command.`,
      );
      return;
    }
    if (!this.ensureTrusted('clean')) {
      return;
    }
    if (this.taskRunner.isRunning(project.id)) {
      void vscode.window.showInformationMessage(`DevSwitcher: a task is already running for ${project.name}.`);
      return;
    }
    // No ensureRequiredChips here: the required chips are the *target* to build/run (and
    // CMake's Preset, which falls back to the first preset by itself), none of which a clean
    // needs — and seeding a CMake Target probes, i.e. configures, i.e. writes the build tree
    // this flow promises not to create.
    const selection = this.store.getSelection(project.id);
    const config = this.activeConfig(project);

    // What "clean" means differs per toolchain, so the adapter declares the scopes it can
    // actually offer and we list them. CMake has exactly one (no per-target clean exists);
    // cargo has two, and they are genuinely different — one wipes the whole workspace.
    // The picker is shown even for a single scope: its description is where the user finds
    // out what is about to disappear, which is the thing that varies.
    let scopes: CleanScope[];
    try {
      scopes = await adapter.cleanScopes(project, selection, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: clean failed — ${message}`);
      return;
    }
    if (scopes.length === 0) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: nothing to clean for ${project.name} — it has not been built yet.`,
      );
      return;
    }

    const picked = await vscode.window.showQuickPick(
      scopes.map((scope) => ({
        label: scope.label,
        description: scope.description,
        detail: scope.detail,
        scopeId: scope.id,
      })),
      { placeHolder: `Clean ${project.name}`, matchOnDescription: true, matchOnDetail: true },
    );
    if (!picked) {
      return; // cancelled
    }

    let task: vscode.Task | undefined;
    try {
      task = await adapter.createCleanTask(project, selection, config, picked.scopeId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: clean failed — ${message}`);
      return;
    }
    if (!task) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: nothing to clean for ${project.name}.`,
      );
      return;
    }

    // One action per project (R38-03): a Clean must not run under a Run still preparing.
    const invocation = this.claim(project, 'clean');
    if (!invocation) {
      return;
    }
    this.statusBar.markActionBusy('build'); // clean reuses the build indicator
    this.statusBar.setStopVisible(true);
    try {
      const result = await this.taskRunner.run(task, project.id);
      // A user-initiated stop ends the task as "not succeeded"; that is not a failure.
      if (!result.succeeded && !invocation.stopped) {
        await this.showTaskFailure('clean', result.exitCode);
      }
    } finally {
      invocation.release();
      await this.renderActive(); // clear the busy spinner
    }
  }

  /**
   * Delete the active project's build tree outright (B-4).
   *
   * Clean removes artifacts and leaves the tree configured; this removes the directory.
   * It exists because v1.2.1 only stopped *new* in-source CMake build trees from
   * appearing — the ones already written into vendored trees and submodules still had to
   * be removed by hand.
   *
   * This is the one destructive action in the extension, so: the adapter only proposes
   * paths, `classifyDeletions` decides which of them are allowed, the user sees every
   * surviving path in full and can strike any of them off, and only then does anything go.
   *
   * The confirmation is a QuickPick rather than a modal. Every other choice in DevSwitcher
   * is made in a picker, a modal's single message line elides long paths in the middle, and
   * its buttons come from the VS Code locale while ours are English — so the one dialog
   * that most needed to be read clearly was the one that read worst.
   */
  async deleteBuildTree(): Promise<void> {
    const context = this.activeContext();
    if (!context) {
      return;
    }
    const { project, adapter } = context;
    if (!adapter.actions.clean || !adapter.buildTreeDirs) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: ${adapter.displayName} has no build tree to delete.`,
      );
      return;
    }
    if (!this.ensureTrusted('delete a build tree')) {
      return;
    }
    if (this.taskRunner.isRunning(project.id)) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: a task is running for ${project.name} — stop it first.`,
      );
      return;
    }

    const selection = this.store.getSelection(project.id);
    const config = this.activeConfig(project);
    let candidates: BuildTreeDir[];
    try {
      candidates = await adapter.buildTreeDirs(project, selection, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: could not work out the build tree — ${message}`);
      return;
    }

    const existing: BuildTreeDir[] = [];
    for (const dir of candidates) {
      if (await this.directoryExists(dir.path)) {
        existing.push(dir);
      }
    }

    const { deletable, refused } = classifyDeletions(existing, {
      workspaceRoot: project.workspaceFolder.uri.fsPath,
      sourceDir: dirname(project.manifestPath),
    });
    if (refused.length > 0) {
      // Refusals are a guard tripping, not routine filtering — say so out loud.
      void vscode.window.showWarningMessage(
        `DevSwitcher: refused to delete ${describeRefusals(refused)}.`,
      );
    }
    if (deletable.length === 0) {
      void vscode.window.showInformationMessage(
        `DevSwitcher: no build tree to delete for ${project.name}.`,
      );
      return;
    }

    const workspaceRoot = project.workspaceFolder.uri.fsPath;
    let targets: BuildTreeDir[] = [...deletable];
    if (confirmBeforeDelete()) {
      const picked = await vscode.window.showQuickPick(buildDeletionItems(deletable, workspaceRoot), {
        title: describeDeletionTitle(project.name, deletable.length),
        placeHolder: `Paths are relative to ${project.workspaceFolder.name}. Deleted outright, not moved to the trash.`,
        canPickMany: true,
        matchOnDetail: true,
      });
      // Escape gives undefined, unchecking every row gives an empty array. Both mean no.
      if (!picked || picked.length === 0) {
        return;
      }
      targets = picked.map((item) => ({ path: item.path, description: item.detail }));
    }

    // One action per project (R38-03): no build may write into the tree while it goes.
    const invocation = this.claim(project, 'delete');
    if (!invocation) {
      return;
    }
    const failed: string[] = [];
    const kept: string[] = []; // not started because Stop came first (R40-01)
    try {
      for (const { path: dir } of targets) {
        // A Stop starts no further deletion; the one already under way cannot be recalled.
        if (invocation.stopped) {
          kept.push(displayPath(dir, workspaceRoot));
          continue;
        }
        try {
          // Outright, not to the trash. People delete a build tree to rebuild from a clean
          // slate, so its contents are worthless the moment they agree to this — and the
          // other reason, getting the disk back, is one the trash actively defeats: a
          // trashed 3 GB target/ still occupies the disk until someone empties the bin.
          //
          // It also keeps the operation inside VS Code. useTrash hands the delete to the
          // Windows shell, which raises its own dialog — in the shell's language, under an
          // admin shield — as soon as anything in the tree is locked, which for a .NET
          // obj/ is whenever the C# extension happens to be running a design-time build.
          // The safety net is the picker above: it comes before the deletion, not after.
          await this.removeDirectory(dir);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failed.push(`${displayPath(dir, workspaceRoot)} (${message})`);
        }
      }
    } finally {
      invocation.release();
    }

    if (kept.length > 0) {
      // Say what actually happened, not "deleted" (R40-01).
      const problems = failed.length > 0 ? ` Could not delete ${failed.join('; ')}.` : '';
      void vscode.window.showWarningMessage(`DevSwitcher: stopped — kept ${kept.join(', ')}.${problems}`);
    } else if (failed.length > 0) {
      void vscode.window.showErrorMessage(`DevSwitcher: could not delete ${failed.join('; ')}.`);
    } else {
      void vscode.window.showInformationMessage(
        `DevSwitcher: deleted the build tree for ${project.name}.`,
      );
    }
    // The tree is gone, so anything the adapter cached about it (CMake File API replies,
    // resolved artifact paths) is stale.
    adapter.invalidateCache(project);
    await this.refresh();
  }

  /**
   * Run the project's program and report it as running exactly while its process lives
   * (R44-02 · R44-05): from the spawn — not from the request, so a run group does not skip
   * a member whose process has not started — to the exit, not to the end of the post-build
   * that follows, which the invocation still holds the project for (ADR-027).
   */
  private async runProgram(invocation: Invocation, task: vscode.Task, project: ProjectInfo): Promise<TaskResult> {
    const started = await this.taskRunner.start(task, project.id);
    // Read from the task itself, so the spawn and the exit show the moment their events
    // fire — not a tick later, when a run group could already have skipped the project as
    // running after its program ended (R44-02, #042).
    invocation.markRunning(() => started.isRunning());
    try {
      return await started.done;
    } finally {
      invocation.markIdle();
    }
  }

  /** Delete one build tree outright (deleteBuildTree). Its own method so a test can watch a
   *  deletion in progress — VS Code's `workspace.fs` cannot be replaced (R40-01). */
  private async removeDirectory(dir: string): Promise<void> {
    await vscode.workspace.fs.delete(vscode.Uri.file(dir), { recursive: true, useTrash: false });
  }

  /** Whether a path exists and is a directory. False on any stat failure (absent, denied). */
  private async directoryExists(path: string): Promise<boolean> {
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(path));
      return (stat.type & vscode.FileType.Directory) !== 0;
    } catch {
      return false;
    }
  }

  /**
   * Stop the active project's running work (F16 companion to Run). Two kinds of work can be
   * live and are stopped here:
   *
   * 1. **A running task** (`run`/`build`) — a single-project `run` awaits the process, so a
   *    long-lived service (a web server, a watcher) keeps the task and the busy spinner up
   *    until stopped. We find the task(s) for the active project by their DevSwitcher task
   *    definition and terminate them; ending the process releases the TaskRunner lock and
   *    clears the spinner. The project is flagged user-stopped so runCargoTask does not
   *    surface the termination as a build/run failure.
   * 2. **An active debug session** — debug sessions are NOT tasks (they don't appear in
   *    `vscode.tasks.taskExecutions`), so a `Debug` started with Ctrl+Alt+D would otherwise
   *    report "nothing running". We stop the active debug session when it is ours: every
   *    adapter names its config `Debug <project name>` and we launch it in the project's
   *    workspace folder, so match on that.
   */
  async stop(): Promise<void> {
    const activeId = this.store.activeProjectId;
    const project = activeId ? this.registry.project(activeId) : undefined;
    if (!activeId || !project) {
      void vscode.window.showInformationMessage('DevSwitcher: no active project to stop.');
      return;
    }
    let stopped = false;

    const executions = vscode.tasks.taskExecutions.filter((execution) => {
      const def = execution.task.definition as { type?: string; projectId?: string };
      const ours = typeof def.type === 'string' && (def.type.startsWith('devSwitcher.') || def.type === BUILD_EVENT_TASK_TYPE);
      return ours && def.projectId === activeId;
    });
    // The action under way for this project, whichever entry point started it (Build, Run,
    // Debug, Clean, a run-group member — R38-03): its own stop, which nobody else can clear.
    const invocation = this.taskRunner.invocations.current(activeId);
    if (executions.length > 0) {
      invocation?.stop(); // suppress the failed toast for this user-initiated stop
      for (const execution of executions) {
        execution.terminate();
      }
      stopped = true;
    }

    // Debug sessions live outside the task system — stop the tracked session(s) we started
    // for this project (see debugSessions).
    for (const entry of this.debugSessions.values()) {
      const { session } = entry;
      if (this.debugSessionOwner(entry) === activeId) {
        await vscode.debug.stopDebugging(session);
        stopped = true;
      }
    }

    // 3. **An invocation between its tasks** — preparing (MSBuild probe, configure, path
    //    lookup) or checking, with no task or session yet. Stop flags it, and the invocation
    //    gives up at its next step instead of starting what was stopped (R34-03).
    if (!stopped && invocation) {
      invocation.stop();
      void vscode.window.showInformationMessage(`DevSwitcher: stopping ${project.name} — nothing more will start.`);
      stopped = true;
    }

    if (!stopped) {
      void vscode.window.showInformationMessage(`DevSwitcher: nothing running for ${project.name}.`);
    }
  }

  /** The scanned project a debug session belongs to — by exact config name (`Debug <name>`,
   *  every adapter's naming) first, else any `Debug …` session in a project's folder. */
  private projectForDebugSession(session: vscode.DebugSession): ProjectInfo | undefined {
    // A session DevSwitcher launched carries its own tag — that names the project exactly,
    // whatever the session is called (R44-01). The name rules below stay for sessions
    // started some other way.
    const launched = launchedProjectOf(session);
    if (launched !== undefined) {
      return this.registry.project(launched);
    }
    const projects = this.registry.getProjects();
    const byName = projects.find((p) => session.name === `Debug ${p.name}`);
    if (byName) {
      return byName;
    }
    if (!session.name.startsWith('Debug ')) {
      return undefined;
    }
    const folder = session.workspaceFolder?.uri.toString();
    return folder ? projects.find((p) => p.workspaceFolder.uri.toString() === folder) : undefined;
  }

  /** Track a starting debug session as ours if it maps to a scanned project (Stop button). */
  noteDebugSessionStarted(session: vscode.DebugSession): void {
    const project = this.projectForDebugSession(session);
    if (project) {
      this.debugSessions.set(session.id, { session, projectId: project.id });
    }
    this.refreshStopButton();
  }

  /** Drop a terminated debug session (by id — reliable, unlike activeDebugSession). */
  noteDebugSessionEnded(session: vscode.DebugSession): void {
    this.debugSessions.delete(session.id);
    this.refreshStopButton();
  }

  /**
   * Debug flow (상세설계서 §7.4): required chips → ensure CodeLLDB → build (abort on
   * failure) → resolve executable + config → start debugging.
   */
  async debug(): Promise<void> {
    const context = this.activeContext();
    if (!context) {
      return;
    }
    const { project, adapter } = context;
    if (!this.ensureTrusted('debug')) {
      return;
    }
    if (this.taskRunner.isRunning(project.id)) {
      void vscode.window.showInformationMessage(`DevSwitcher: a task is already running for ${project.name}.`);
      return;
    }
    if (!(await this.ensureRequiredChips(project, adapter))) {
      return;
    }
    for (const extensionId of adapter.requiredExtensions) {
      const available = await ensureExtension(
        extensionId,
        `Debugging ${adapter.displayName} needs ${extensionId}. Install it?`,
      );
      if (!available) {
        const runDoctor = 'Run Doctor';
        const choice = await vscode.window.showWarningMessage(
          'DevSwitcher: debug cancelled — required extension is missing.',
          runDoctor,
        );
        if (choice === runDoctor) {
          void this.doctor();
        }
        return;
      }
    }

    const selection = this.store.getSelection(project.id);
    const config = this.activeConfig(project);
    const invocation = this.claim(project, 'debug');
    if (!invocation) {
      return;
    }
    let handedOver = false; // the debug session now owns the release (R40-05)
    this.statusBar.markActionBusy('debug');
    this.statusBar.setStopVisible(true); // stoppable from the start; renderActive/debug events recompute
    try {
      // Two-stage adapters (CMake) configure with the overlay before the build (§7.4).
      await adapter.prepareInvocation?.(project, selection, config);
      // Adapter veto (ADR-019) — e.g. a CMake library target cannot be debugged.
      if (adapter.validateAction) {
        const blocked = await adapter.validateAction('debug', project, selection, config);
        if (blocked) {
          void vscode.window.showInformationMessage(`DevSwitcher: ${blocked}`);
          return;
        }
      }
      if (invocation.stopped) {
        return; // Stop pressed while preparing or checking (R34-03) — start nothing
      }
      // Pre-build commands (F21/C-5) run before the debug build, as before Build/Run (R-5).
      if (!(await this.runBuildEvents(invocation, project, config.preBuild, 'pre'))) {
        return;
      }
      // Compiled languages build a debuggable artifact first; Node opts out
      // (debugRequiresBuild:false) — it debugs the npm script directly (ADR-016).
      const debugBuilds = adapter.actions.build && adapter.actions.debugRequiresBuild !== false;
      if (debugBuilds) {
        if (invocation.stopped) {
          return;
        }
        const build = await this.taskRunner.run(adapter.createBuildTask(project, selection, config), project.id);
        if (!build.succeeded) {
          if (invocation.stopped) {
            return; // the user pressed Stop during the build — not a failure to report
          }
          const showProblems = 'Show Problems';
          const choice = await vscode.window.showErrorMessage(
            `DevSwitcher: build failed (exit ${build.exitCode ?? 'unknown'}); cannot start debugging.`,
            showProblems,
          );
          if (choice === showProblems) {
            void vscode.commands.executeCommand('workbench.actions.view.problems');
          }
          return;
        }
      }
      // Post-build commands follow the build they belong to — before the debugger starts.
      if (debugBuilds && !(await this.runBuildEvents(invocation, project, config.postBuild, 'post'))) {
        return;
      }
      if (invocation.stopped) {
        return;
      }
      const debugConfig = await adapter.createDebugConfig(project, selection, config);
      if (invocation.stopped) {
        return; // Stop pressed while the debugger and the executable were resolved (R34-03)
      }
      // The session holds the project until it ends, as a running task does (R40-05): no
      // Build or Clean on the project while it is being debugged, and a run group sees it
      // as running (skips it as ready).
      const session = await launchDebugSession(project, debugConfig);
      if (session) {
        invocation.markRunning(() => session.isRunning());
        handedOver = true;
        void session.done.finally(() => {
          invocation.markIdle();
          invocation.release();
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: debug failed — ${message}`);
    } finally {
      if (!handedOver) {
        invocation.release();
      }
      await this.renderActive();
    }
  }

  /**
   * Export selections + invocation overlays to a `devswitcher.profile.json` (F12,
   * 상세설계서 §6.3). projectIds are machine-independent, so the file shares across
   * clones. activeProjectId is dropped by buildProfileExport.
   */
  async exportProfile(): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const defaultUri = folder ? vscode.Uri.joinPath(folder.uri, DEFAULT_PROFILE_FILE) : undefined;
    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'DevSwitcher profile': ['json'] },
      saveLabel: 'Export DevSwitcher profile',
    });
    if (!target) {
      return; // cancelled
    }
    const payload = buildProfileExport(this.store.getState(), new Date().toISOString());
    const text = JSON.stringify(payload, null, 2);
    try {
      await vscode.workspace.fs.writeFile(target, Buffer.from(text, 'utf8'));
      void vscode.window.showInformationMessage(`DevSwitcher: exported profile to ${target.fsPath}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: export failed — ${message}`);
    }
  }

  /**
   * Import a `devswitcher.profile.json` (F12, §6.3): read → parse/validate → merge
   * (only projectIds present in the current scan) → persist → refresh (reconciles
   * away values the manifest no longer offers). Foreign-clone projects are reported
   * as skipped, not written.
   */
  async importProfile(): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const picked = await vscode.window.showOpenDialog({
      defaultUri: folder?.uri,
      canSelectMany: false,
      filters: { 'DevSwitcher profile': ['json'] },
      openLabel: 'Import DevSwitcher profile',
    });
    const source = picked?.[0];
    if (!source) {
      return; // cancelled
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(source);
      let imported = parseProfileExport(Buffer.from(bytes).toString('utf8'));
      const knownIds = this.registry.getProjects().map((p) => p.id);
      // Pre/post-build commands are shell commands that run on the next build without
      // another prompt, so a shared profile shows them before they are installed (R-5).
      const commands = importedBuildCommands(imported, knownIds);
      if (commands.length > 0) {
        const choice = await this.confirmImportedCommands(commands);
        if (choice === undefined) {
          return; // cancelled — nothing imported
        }
        if (choice === 'without') {
          imported = withoutBuildCommands(imported);
        }
      }
      const merge = mergeImport(this.store.getState(), imported, knownIds);
      await this.store.importState(merge.next);
      await this.refresh(); // reconcile imported values + re-render + view-sync
      const summary =
        merge.skipped.length > 0
          ? `imported ${merge.applied.length} project(s); skipped ${merge.skipped.length} not in this workspace.`
          : `imported ${merge.applied.length} project(s).`;
      void vscode.window.showInformationMessage(`DevSwitcher: ${summary}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: import failed — ${message}`);
    }
  }

  /**
   * Ask whether an import may install the pre/post-build commands it carries — a QuickPick,
   * like every other choice here (D-26), listing each command under the two answers.
   * Picking a listed command (not an answer) counts as cancel.
   */
  private async confirmImportedCommands(commands: ImportedBuildCommand[]): Promise<'with' | 'without' | undefined> {
    type Item = vscode.QuickPickItem & { choice?: 'with' | 'without' };
    const nameOf = (id: string): string => this.registry.project(id)?.name ?? id;
    const items: Item[] = [
      { label: '$(check) Import with these commands', choice: 'with' },
      { label: '$(circle-slash) Import without the build commands', choice: 'without' },
      { label: 'Commands in this profile', kind: vscode.QuickPickItemKind.Separator },
      ...commands.map((c) => ({
        label: `$(terminal) ${c.commandLine}`,
        description: `${nameOf(c.projectId)} · ${c.profile} · ${c.phase}-build`,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: `This profile adds ${commands.length} pre/post-build command(s) — they run on your next build`,
      placeHolder: 'Import the commands too?',
      ignoreFocusOut: true,
    });
    return picked?.choice;
  }

  /**
   * Start wizard (F20, 상세설계서 §14): pick folder → language → name, then let the
   * chosen adapter's createProjectTask scaffold via its native tool (ADR-010 — the
   * extension never writes files). On success we rescan and auto-switch to the new
   * project (OQ-001). A missing native toolchain surfaces the failure with a Doctor
   * entry point (F19). Stub adapters (until TASK-023) throw NOT_IMPLEMENTED, caught here.
   */
  async newProject(): Promise<void> {
    const adapters = this.registry.creatableAdapters();
    const result = await runNewProjectWizard(adapters.map((a) => ({ id: a.id, displayName: a.displayName })));
    if (!result) {
      return; // cancelled, or no workspace folder
    }
    const adapter = this.registry.adapter(result.adapterId);
    if (!adapter) {
      return;
    }
    const creation = adapter.createProject(result.target);
    if (creation.kind === 'task') {
      // Native scaffolder (cargo new / dotnet new) — a missing toolchain fails the
      // task, so offer Doctor (F19). Needs a trusted workspace to run the process.
      if (!this.ensureTrusted('create a project')) {
        return;
      }
      const lockKey = `new:${result.adapterId}:${result.target.folderUri.fsPath}${sep}${result.target.projectName}`;
      const run = await this.taskRunner.run(creation.task, lockKey);
      if (!run.succeeded) {
        const runDoctor = 'Run Doctor';
        const choice = await vscode.window.showErrorMessage(
          `DevSwitcher: project creation failed (exit ${run.exitCode ?? 'unknown'}). Is the ${adapter.displayName} toolchain installed?`,
          runDoctor,
        );
        if (choice === runDoctor) {
          void this.doctor();
        }
        return;
      }
    } else if (!(await this.writeProjectFiles(result.target, creation.files))) {
      return; // scaffold-by-files write failed (message already shown)
    }
    // Success — rescan picks up the new manifest and auto-switches to it (OQ-001). In
    // v1 only Cargo scans, so cmake/dotnet/python are created on disk but appear in
    // the switcher once their adapter is implemented (v2, scope A).
    await this.refresh();
    const created = this.findCreatedProject(result.target);
    if (created) {
      await this.store.setActiveProject(created.id);
      await this.renderActive();
      void vscode.window.showInformationMessage(`DevSwitcher: created and switched to ${created.name}.`);
    } else {
      void vscode.window.showInformationMessage(`DevSwitcher: created ${result.target.projectName}.`);
    }
  }

  /**
   * Scaffold-by-files creation (cmake/python, D-13) — write the template into
   * `<folder>/<name>/` via workspace.fs (no native scaffolder exists for these).
   * Returns false on failure (message shown).
   */
  private async writeProjectFiles(target: NewProjectTarget, files: ProjectFile[]): Promise<boolean> {
    try {
      const root = vscode.Uri.joinPath(target.folderUri, target.projectName);
      await vscode.workspace.fs.createDirectory(root);
      for (const file of files) {
        const uri = vscode.Uri.joinPath(root, ...file.relativePath.split('/'));
        await vscode.workspace.fs.writeFile(uri, Buffer.from(file.content, 'utf8'));
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`DevSwitcher: project creation failed — ${message}`);
      return false;
    }
  }

  /** The scanned project whose manifest lives under the just-created `<folder>/<name>/`. */
  private findCreatedProject(target: NewProjectTarget): ProjectInfo | undefined {
    const prefix = join(target.folderUri.fsPath, target.projectName) + sep;
    return this.registry.getProjects().find((p) => p.manifestPath.startsWith(prefix));
  }

  /**
   * Tasks are restricted in an untrusted workspace — VS Code won't run the process, so
   * the process-end event never arrives. Guard before launching so we surface a clear
   * message instead of a stuck spinner. Returns false when the workspace isn't trusted.
   */
  private ensureTrusted(action: string): boolean {
    if (vscode.workspace.isTrusted) {
      return true;
    }
    void vscode.window.showWarningMessage(`DevSwitcher: trust this workspace to ${action}.`);
    return false;
  }

  /** Build/run flow (상세설계서 §7.3): validate required chips → run → surface failure. */
  private async runCargoTask(
    project: ProjectInfo,
    adapter: LanguageAdapter,
    action: 'build' | 'run',
  ): Promise<void> {
    if (!this.ensureTrusted(action)) {
      return;
    }
    if (this.taskRunner.isRunning(project.id)) {
      void vscode.window.showInformationMessage(`DevSwitcher: a task is already running for ${project.name}.`);
      return;
    }
    if (!(await this.ensureRequiredChips(project, adapter))) {
      return; // user cancelled a required-chip pick (E4)
    }
    const selection = this.store.getSelection(project.id);
    const config = this.activeConfig(project);

    const invocation = this.claim(project, action);
    if (!invocation) {
      return;
    }
    this.statusBar.markActionBusy(action);
    this.statusBar.setStopVisible(true); // stoppable while the task runs; the finally recomputes
    try {
      // Two-stage adapters (CMake) configure with the overlay here, before the build task
      // (which is a single `cmake --build`). A configure failure aborts the invocation.
      try {
        await adapter.prepareInvocation?.(project, selection, config);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`DevSwitcher: ${action} preparation failed — ${message}`);
        return;
      }
      // Adapter veto (ADR-019) — e.g. a CMake library target runs nowhere (build-only).
      // Checked after prepareInvocation so the metadata cache answering it is warm.
      if (action === 'run' && adapter.validateAction) {
        const blocked = await adapter.validateAction('run', project, selection, config);
        if (blocked) {
          void vscode.window.showInformationMessage(`DevSwitcher: ${blocked}`);
          return;
        }
      }
      if (invocation.stopped) {
        return; // Stop pressed while preparing or checking (R34-03) — start nothing
      }
      // Pre-build commands (F21/C-5) run first; a failure aborts the build.
      if (!(await this.runBuildEvents(invocation, project, config.preBuild, 'pre'))) {
        return;
      }
      // A run may need a prior build (CMake: run executes a pre-built artifact, not a
      // self-building command). Build the target first and abort if it fails.
      if (action === 'run' && adapter.actions.runRequiresBuild) {
        if (invocation.stopped) {
          return;
        }
        const build = await this.taskRunner.run(adapter.createBuildTask(project, selection, config), project.id);
        if (!build.succeeded) {
          if (!invocation.stopped) {
            await this.showTaskFailure('build', build.exitCode);
          }
          return;
        }
      }
      // A Stop that landed as the build succeeded: no path lookup either — it is a step that
      // starts something (an MSBuild evaluation for VS), ADR-027 (R40-02).
      if (invocation.stopped) {
        return;
      }
      // The run path may depend on what the build just used (VS TargetPath, R32-02/03):
      // the adapter looks it up now, asynchronously, and the sync run task reads it.
      if (action === 'run' && adapter.prepareRun) {
        try {
          await adapter.prepareRun(project, selection, config);
        } catch (error) {
          if (!invocation.stopped) {
            const message = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(`DevSwitcher: run preparation failed — ${message}`);
          }
          return;
        }
      }
      // A Stop pressed since the last task — during the checks or prepareRun's lookup, when
      // nothing was running to terminate — means the main task never starts (R34-03).
      if (invocation.stopped) {
        return;
      }
      // Task built after prepareInvocation so a sync run task (CMake) can read the warm cache.
      const task =
        action === 'build'
          ? adapter.createBuildTask(project, selection, config)
          : adapter.createRunTask(project, selection, config);
      const result = action === 'build' ? await this.taskRunner.run(task, project.id) : await this.runProgram(invocation, task, project);
      if (!result.succeeded) {
        // A user-initiated stop (devSwitcher.stop) ends the task as "not succeeded"; that is
        // not a failure, so skip the error toast for it.
        if (!invocation.stopped) {
          await this.showTaskFailure(action, result.exitCode);
        }
        return;
      }
      // Post-build commands run only after the build/run succeeds.
      await this.runBuildEvents(invocation, project, config.postBuild, 'post');
    } finally {
      invocation.release();
      await this.renderActive(); // clear the busy spinner
    }
  }

  /** Report a failed build/run with a "Show Problems" affordance (E?/§7.3). */
  private async showTaskFailure(action: string, exitCode: number | undefined): Promise<void> {
    const showProblems = 'Show Problems';
    const choice = await vscode.window.showErrorMessage(
      `DevSwitcher: ${action} failed (exit ${exitCode ?? 'unknown'}).`,
      showProblems,
    );
    if (choice === showProblems) {
      void vscode.commands.executeCommand('workbench.actions.view.problems');
    }
  }

  /**
   * Run each pre/post-build command in order (F21/C-5), aborting on the first failure.
   * Shares the project's run lock, so the commands and the main task stay serialized.
   * Returns false when a command fails (the caller aborts the build).
   */
  private async runBuildEvents(
    invocation: Invocation,
    project: ProjectInfo,
    commands: string[] | undefined,
    phase: BuildEventPhase,
  ): Promise<boolean> {
    // A Stop before any command, between two of them, or as the last one succeeds ends the
    // invocation here like a failed command — nothing after it starts (R36-04 · R38-02).
    if (invocation.stopped) {
      return false;
    }
    const result = await runBuildEvents(this.taskRunner, project, commands, phase, () => invocation.stopped);
    if (!result.ok) {
      if (!result.cancelled && !invocation.stopped) {
        void vscode.window.showErrorMessage(`DevSwitcher: ${describeBuildEventFailure(phase, result)}`);
      }
      return false;
    }
    return true;
  }

  /**
   * Claim the project for one action (Build, Run, Debug, Clean, Delete Build Tree);
   * undefined (with a message) while another action — from here or a run group — is still
   * preparing or running (R36-05 · R38-03). The claim is shared through the TaskRunner, so a
   * run-group member cannot prepare the project alongside a Run either. Synchronous on
   * purpose: the check and the claim must not have an await between them.
   */
  private claim(project: ProjectInfo, kind: string): Invocation | undefined {
    const invocation = this.taskRunner.isRunning(project.id) ? undefined : this.taskRunner.invocations.claim(project.id, kind);
    if (!invocation) {
      void vscode.window.showInformationMessage(`DevSwitcher: a task is already running for ${project.name}.`);
    }
    return invocation;
  }

  /** E4: prompt any required chip that is unset before running; false = cancelled. */
  private async ensureRequiredChips(project: ProjectInfo, adapter: LanguageAdapter): Promise<boolean> {
    for (const chip of adapter.chips) {
      if (!chip.required || this.store.getValue(project.id, chip.id) !== undefined) {
        continue;
      }
      // A required chip that doesn't apply to this project (e.g. the Preset chip when there
      // is no CMakePresets.json) must not block the action (TASK-041).
      if (chip.appliesTo && !(await chip.appliesTo(project))) {
        continue;
      }
      // Seed for real first. applyDefaults runs with probe:false (a project switch must not
      // configure anything), so an unseeded chip here may simply be one whose default was
      // unknowable then — a sole CMake target in a tree that had never been configured. This
      // is the action the user asked for, so probing is fair, and it keeps the old behaviour
      // of auto-picking a lone target instead of prompting for it (KB antipattern #10:
      // default seeding is an invariant of "about to run", not of "became active").
      if (chip.defaultValue) {
        try {
          const seeded = await chip.defaultValue(project, this.chipContext(project));
          if (seeded !== undefined) {
            await this.store.setValue(project.id, chip.id, seeded);
            this.renderBar(adapter, project);
            continue;
          }
        } catch {
          // default unavailable — fall through to the prompt
        }
      }
      const value = await pickChipValue(chip, project, undefined, undefined, this.chipContext(project));
      if (value === undefined) {
        return false;
      }
      await this.store.setValue(project.id, chip.id, value);
      this.renderBar(adapter, project);
    }
    return true;
  }

  /** What a chip query knows about a project (ADR-024): its chip values + overlay. */
  private chipContext(project: ProjectInfo): { selection: Selection; config: InvocationConfig } {
    return { selection: this.store.getSelection(project.id), config: this.activeConfig(project) };
  }

  /** The invocation overlay for the active (project × profile) (ADR-011). */
  private activeConfig(project: ProjectInfo): InvocationConfig {
    const profile = this.store.getValue(project.id, 'profile');
    return this.store.getInvocation(project.id, typeof profile === 'string' ? profile : 'dev');
  }

  /** Re-render the status bar from current state — public so the settings page can
   *  push its changes (setChipValue/switchProject) back to the status bar. */
  async renderActive(): Promise<void> {
    // Renders overlap (a refresh, a chip pick, a task ending). The one that started last
    // owns the bar: an older render resuming after an await would otherwise paint the
    // previous project's chips and hidden set over the current one.
    const generation = ++this.renderGeneration;
    const context = this.activeContext();
    if (!context) {
      this.statusBar.hideAll();
      this.viewSync();
      return;
    }
    const { project, adapter } = context;
    const hidden = await this.resolveHiddenChips(project, adapter);
    if (generation !== this.renderGeneration) {
      return;
    }
    this.hiddenChips = hidden;
    await this.applyDefaults(project, adapter);
    if (generation !== this.renderGeneration) {
      return;
    }
    this.renderBar(adapter, project);
    this.refreshStopButton();
    this.viewSync();
  }

  /**
   * Drive the status-bar Stop button from the active project's running state: a live
   * `run`/`build` task, or an active debug session that is ours (named `Debug <project>` or
   * launched in the project's folder). Called on renders, at action start, and on debug
   * session start/end (wired in extension.ts) so the button appears only while something can
   * be stopped.
   */
  refreshStopButton(): void {
    const activeId = this.store.activeProjectId;
    if (!activeId) {
      this.statusBar.setStopVisible(false);
      return;
    }
    const taskRunning = this.taskRunner.isRunning(activeId);
    const debugRunning = [...this.debugSessions.values()].some((s) => this.debugSessionOwner(s) === activeId);
    this.statusBar.setStopVisible(taskRunning || debugRunning);
  }

  /** Render the status bar for the active project honouring the resolved chip visibility. */
  private renderBar(adapter: LanguageAdapter, project: ProjectInfo): void {
    this.statusBar.render(adapter, project, this.store.getSelection(project.id), {
      hiddenChipIds: this.hiddenChips,
    });
  }

  /**
   * Chip ids not applicable to this project (TASK-041). A chip with an `appliesTo`
   * predicate that resolves false is hidden — CMake uses it to swap the Preset chip for
   * profile/architecture. A predicate that throws leaves the chip visible (fail-open).
   */
  private async resolveHiddenChips(project: ProjectInfo, adapter: LanguageAdapter): Promise<ReadonlySet<string>> {
    const hidden = new Set<string>();
    for (const chip of adapter.chips) {
      if (!chip.appliesTo) {
        continue;
      }
      try {
        if (!(await chip.appliesTo(project))) {
          hidden.add(chip.id);
        }
      } catch {
        // applicability unknown — keep the chip visible rather than silently dropping it
      }
    }
    return hidden;
  }

  /**
   * Seed unset chips from their defaultValue (e.g. profile=dev, sole bin target).
   *
   * Runs on every render, so it seeds with `probe: false`: switching to a project must not
   * make an adapter do work with side effects (CMake would configure, writing a build tree
   * into the source dir). A chip that cannot answer cheaply stays unset until
   * ensureRequiredChips seeds it for real, just before the action that needs it.
   */
  private async applyDefaults(project: ProjectInfo, adapter: LanguageAdapter): Promise<void> {
    for (const chip of adapter.chips) {
      if (this.hiddenChips.has(chip.id)) {
        continue; // don't seed a chip this project doesn't show (e.g. profile under a preset)
      }
      if (!chip.defaultValue || this.store.getValue(project.id, chip.id) !== undefined) {
        continue;
      }
      try {
        const value = await chip.defaultValue(project, { probe: false, ...this.chipContext(project) });
        if (value !== undefined) {
          await this.store.setValue(project.id, chip.id, value);
        }
      } catch {
        // listItems/metadata unavailable — leave unset, render shows `(label)`
      }
    }
  }

  /**
   * listItems ids per (project × chip) for the projects that have stored selections.
   *
   * Asks each chip for what it already knows (`probe: false`) rather than letting it do
   * work with side effects: this runs on activation and on every rescan, across every
   * project the user has ever picked a chip on, so probing would configure a whole
   * workspace of CMake trees just for a bookkeeping pass.
   *
   * An empty answer is treated as *no* answer and the chip is omitted, exactly like the
   * failure path — reconcileValues leaves an absent chip's value untouched, whereas an
   * empty id list would delete the user's stored selection. Erring toward keeping a stale
   * value is right here: the next real listItems (picker, build) reconciles it properly.
   *
   * Item aliases (ChipItem.aliases, ADR-026) come along so reconcile can rename a former
   * id instead of dropping it.
   */
  private async gatherValidItems(projects: ProjectInfo[]): Promise<{
    valid: Record<string, Record<string, string[]>>;
    aliases: Record<string, Record<string, Record<string, string>>>;
  }> {
    const scanned = new Map(projects.map((p) => [p.id, p]));
    const result: Record<string, Record<string, string[]>> = {};
    const aliases: Record<string, Record<string, Record<string, string>>> = {};
    for (const projectId of this.store.getSelectedProjectIds()) {
      const project = scanned.get(projectId);
      if (!project) {
        continue; // not scanned this pass — reconcile keeps it as-is
      }
      const adapter = this.registry.adapterFor(project);
      if (!adapter) {
        continue;
      }
      const byChip: Record<string, string[]> = {};
      for (const chip of adapter.chips) {
        try {
          // probe:false — this runs on every activation and rescan, for every project with
          // stored state. Probing here would configure each of them (CMake), writing a build
          // tree into source directories the user never asked us to touch.
          const items = await chip.listItems(project, { probe: false, ...this.chipContext(project) });
          if (items.length === 0) {
            continue; // no answer (e.g. an unconfigured tree) — see below
          }
          byChip[chip.id] = items.map((item) => item.id);
          for (const item of items) {
            for (const alias of item.aliases ?? []) {
              ((aliases[projectId] ??= {})[chip.id] ??= {})[alias] = item.id;
            }
          }
        } catch {
          // chip unavailable — omit so reconcile leaves its value untouched
        }
      }
      result[projectId] = byChip;
    }
    return { valid: result, aliases };
  }

  private activeContext(): { project: ProjectInfo; adapter: LanguageAdapter } | undefined {
    const projectId = this.store.activeProjectId;
    const project = projectId !== undefined ? this.registry.project(projectId) : undefined;
    if (!project) {
      return undefined;
    }
    const adapter = this.registry.adapterFor(project);
    return adapter ? { project, adapter } : undefined;
  }
}
