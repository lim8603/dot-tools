import * as vscode from 'vscode';

/**
 * Core type definitions — the single source of truth for the extension's types.
 *
 * Adapters, UI, and the orchestrator import from here only (coding_convention:
 * "types.ts 단일 지점"). Dependency direction is UI -> Orchestrator -> Adapter;
 * never the reverse (INV-2).
 *
 * Source of truth: interface_contract.md §2~§7 and data_model.md §2.
 */

// ─────────────────────────────────────────────────────────────────────────────
// §2. Chip framework (ADR-003)
// The status bar, QuickPick, and settings page act on descriptors only — they
// never know which language an adapter speaks (BR-003).
// ─────────────────────────────────────────────────────────────────────────────

/** A chip value. multiSelect chips (e.g. Cargo features) carry string[]. */
export type ChipValue = string | string[];

/** One selectable item shown in a chip's QuickPick. */
export interface ChipItem {
  id: string;
  label: string;
  description?: string; // QuickPick right-side description
  detail?: string; // QuickPick bottom detail line
  /** Hidden until the secondary toggle is on (e.g. not-installed targets, §13.4). */
  secondary?: boolean;
  /**
   * Former ids that name this same item (ADR-026). A stored value equal to an alias is
   * moved to `id` on reconcile instead of being dropped — for an adapter whose item ids
   * changed meaning, e.g. a VS solution member's platform `Win32` now listed as `x86`.
   */
  aliases?: string[];
}

/**
 * What a chip query knows about the request (ADR-024). `probe: false` asks for what is
 * known without side effects (see listItems). `selection` / `config` are the project's
 * current chip values and invocation overlay: an adapter whose list depends on them — a
 * CMake Target list read from the tree the build will actually use (selected preset,
 * platform, overlay) — uses them; others ignore them. Callers pass what they have; both
 * are optional, so an adapter must still answer without them.
 */
export interface ChipQueryOptions {
  probe?: boolean;
  selection?: Selection;
  config?: InvocationConfig;
}

/**
 * One status-bar chip declared by an adapter. The status bar, QuickPick, and
 * settings page operate purely on this descriptor.
 */
export interface ChipDescriptor {
  id: string; // 'profile' | 'architecture' | 'features' | 'target' | 'environment'
  icon: string; // codicon name
  label: string; // QuickPick placeholder / settings tab name
  multiSelect?: boolean; // when true the value is string[] (features)
  required?: boolean; // when unset, block the action (e.g. target)
  /**
   * When set, the QuickPick hides `secondary` items behind a toggle button whose
   * tooltip is this string (e.g. 'Show installable targets'), so a long tail of
   * not-installed options stays collapsed by default (§13.4). Single-select only.
   */
  secondaryToggle?: string;
  /**
   * Read the available items from the canonical source (e.g. Cargo.toml).
   *
   * `opts.probe: false` asks for what is already known without doing work that has side
   * effects — for CMake, listing targets otherwise runs a configure, which writes a build
   * tree into the source directory. The UI passes it where the list is decoration rather
   * than a request (the project cards' per-chip counts, drawn for every scanned project),
   * and omits it where the user asked to see the list (a chip picker, the settings page's
   * chip editor). Adapters with no such cost ignore it; returning fewer items — or none —
   * is a valid answer to `probe: false`.
   */
  listItems(project: ProjectInfo, opts?: ChipQueryOptions): Promise<ChipItem[]>;
  /** Abbreviated rendering for the status bar. */
  format?(value: ChipValue): string;
  /**
   * Status-bar text when no value is stored, shown value-style instead of the
   * '(Label)' prompt (e.g. 'default' for the optional architecture chip = host
   * target). Leave unset for chips whose blank state should read as "pick me".
   */
  unsetText?: string;
  /**
   * Item id that means "clear this chip" — picking it removes the stored value so the
   * chip returns to its unset (`unsetText`) state. Lets an optional chip offer a way
   * back to default (e.g. the architecture chip's 'Host default' entry).
   */
  clearValueId?: string;
  /**
   * For `statusBar.selectedOnly`: does this (defined) value read as "no active
   * selection"? A stored value can still be the default (e.g. features holding only
   * 'default'), which should hide like an unset chip. Defaults to "empty array".
   */
  isBlank?(value: ChipValue): boolean;
  /**
   * Seed value for an unset chip. Takes the same `opts.probe` as listItems: the seeding
   * that happens on project switch passes `probe: false` (selecting a project is not a
   * request to configure it), while seeding just before an action leaves it on, so a
   * sole target/script is still auto-picked instead of prompting.
   */
  defaultValue?(project: ProjectInfo, opts?: ChipQueryOptions): Promise<ChipValue | undefined>;
  /**
   * Optional post-pick hook (F19 §13.4). Runs after the user picks a value, before it
   * is stored; return false to abort the selection. The Architecture chip uses it to
   * `rustup target add` a not-installed target (declined/failed install → not stored).
   */
  onPick?(project: ProjectInfo, value: ChipValue): Promise<boolean>;
  /**
   * Optional per-project applicability gate (TASK-041). When it resolves false the chip is
   * hidden for that project — and skipped by the required-chip prompt and default seeding —
   * so an adapter can swap which chips a project shows. CMake uses it to present the Preset
   * chip only when CMakePresets.json exists (hiding profile/architecture then), and the
   * reverse when it doesn't. Omitted = the chip always applies. The UI stays language-
   * agnostic: it consults this predicate only, never learns about presets (BR-003).
   */
  appliesTo?(project: ProjectInfo): Promise<boolean>;
}

// ─────────────────────────────────────────────────────────────────────────────
// §3. Project & selection state
// ─────────────────────────────────────────────────────────────────────────────

/** A detected project. */
export interface ProjectInfo {
  /** `${adapterId}:${manifestPath relative to workspace}` — machine-independent (ADR-006). */
  id: string;
  name: string; // display name (package name, etc.)
  adapterId: string;
  manifestPath: string; // absolute manifest path
  workspaceFolder: vscode.WorkspaceFolder; // multi-root aware
  /**
   * The root project this one nests under (ADR-019) — e.g. a CMake add_subdirectory
   * target dir under its project() root. UIs render sub-projects indented beneath their
   * parent; omitted for top-level projects. Declarative only — the UI never interprets
   * the language behind it (INV-2).
   */
  parentId?: string;
  /**
   * True when the project only produces libraries (no runnable artifact) — e.g. a CMake
   * add_library-only dir. Library-only sub-projects can be hidden from the project
   * QuickPick via `devSwitcher.projects.showLibraries` (ADR-019).
   */
  library?: boolean;
}

/**
 * The user's chip selections for a project. Holds chip picks only — the
 * invocation overlay travels separately (see InvocationConfig, OQ-002).
 */
export interface Selection {
  projectId: string;
  values: Record<string, ChipValue>; // chipId -> value (includes the profile chip)
}
// NOTE: runArgs was promoted to InvocationConfig.runArgs and is stored per
// (project × profile) (ADR-011). Selection carries chip picks only.

/** What action buttons an adapter supports. */
export interface ActionCapabilities {
  /** Whether a "build" concept exists. false hides the build button (Python). */
  build: boolean;
  /**
   * Whether `run` must build first. True when the adapter's run task executes a pre-built
   * artifact rather than a self-building command — CMake (`cmake --build` then run the exe).
   * Omitted (false) for single-command runs (cargo run / dotnet run / python script).
   */
  runRequiresBuild?: boolean;
  /**
   * Whether the debug flow (§7.4) runs a build before launching the debugger. Defaults to
   * `build` — the compiled languages debug a pre-built artifact (delve/coreclr/cppvsdbg need
   * the binary), so the orchestrator builds first. Node sets this false: it debugs the
   * selected npm script directly (ADR-016), and npm's own script lifecycle (prestart /
   * prebuild hooks) handles any building — forcing a separate `<pm> run build` would break
   * projects without a `build` script. Ignored when `build` is false.
   */
  debugRequiresBuild?: boolean;
  /**
   * Whether the toolchain has a "clean" concept worth exposing (B-4). True for the five
   * languages with a real clean command (cargo/cmake/msbuild/dotnet/go); false for Node
   * and Python, which have no standard one — npm scripts may define `clean`, but
   * `actions` is a static declaration and cannot vary per project.
   *
   * Gates BOTH clean and delete-build-tree in the orchestrator, so an adapter that
   * declares false is never asked for either.
   */
  clean?: boolean;
  // run/debug are common to every language and need no declaration.
}

/**
 * B-4 — one scope the Clean command can run at, declared by the adapter.
 *
 * "Clean" means different things per toolchain: `cargo clean` empties the whole workspace
 * target dir, `dotnet clean` touches one project, and CMake has no per-target clean at all.
 * Rather than pick one meaning and be wrong for most adapters, each adapter declares the
 * scopes it can actually offer and the UI lists them. Same shape as ChipDescriptor: the UI
 * renders a declaration and stays language-ignorant (ADR-003 / INV-2).
 */
export interface CleanScope {
  /** Stable id, handed back to createCleanTask. Conventionally 'target' | 'project' | 'all'. */
  id: string;
  /** QuickPick label — the adapter's own wording. */
  label: string;
  /** What exactly this removes; shown beside the label. */
  description?: string;
  /** A second line for anything the user should know before choosing (e.g. a shared tree). */
  detail?: string;
}

/**
 * B-4 — a directory the adapter says can be deleted outright, with what it actually is.
 *
 * A bare path is not enough to decide by. `<project>/build` and `<root>/build` look alike
 * in a confirmation prompt, and a sub-project's CMake tree belongs to its root and is
 * shared with its siblings — the kind of thing that has to be said, not inferred. The
 * description is shown next to the path before anything is removed.
 *
 * These are candidates, not permissions: core/cleanPlan.ts refuses anything outside the
 * workspace or equal to the project source directory before a byte is deleted.
 */
export interface BuildTreeDir {
  /** Absolute path. */
  path: string;
  /** What this directory is, in the user's terms. */
  description: string;
}

/** Result of running a task, surfaced by the TaskRunner (ADR-002). */
export interface TaskResult {
  exitCode: number | undefined;
  succeeded: boolean; // exitCode === 0
}

/**
 * Readiness of a task started by TaskRunner.start (C-6 / ADR-015). `started` is true
 * once the task's process has spawned (the run-group readiness signal); false when the
 * task ended before any process started (untrusted workspace, or an immediate failure).
 */
export interface StartResult {
  started: boolean;
}

/**
 * A long-lived task started (not awaited-to-exit) by TaskRunner.start for a run group
 * (C-6 / MS-013 / ADR-015). The group advances on `ready` (process spawn) rather than
 * on exit, and `terminate()` stops the task during teardown. The per-project lock is
 * held for the task's whole lifetime and released when it exits or is terminated.
 */
export interface StartedTask {
  readonly lockKey: string;
  /** Resolves when the process spawns, or {started:false} if the task ended first. */
  readonly ready: Promise<StartResult>;
  /** Resolves when the task's process exits (or the task ends without one). */
  readonly done: Promise<TaskResult>;
  /** Whether the program is live right now: spawned (a debug session: identified) and not
   *  yet ended. Read synchronously from the task's own events, so it turns false in the very
   *  event that ends it — `done`'s reactions come a tick later (R44-02). */
  isRunning(): boolean;
  /** A debug session that started but cannot be told to be this launch's (R48-01): nothing
   *  holds the project for it, Stop cannot reach it, and `done` resolves at once. */
  readonly untracked?: boolean;
  /** Stop the running task (teardown). */
  terminate(): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// §5. Project creation (F20 / ADR-010)
// File creation is delegated to the native tool; the extension only orchestrates.
// ─────────────────────────────────────────────────────────────────────────────

/** Where and what to create for the start wizard (F20). */
export interface NewProjectTarget {
  folderUri: vscode.Uri; // target folder (empty workspace folder or user-chosen)
  projectName: string;
}

/** Task type used by native create tasks (cargo/dotnet, F20) — registered in
 *  package.json contributes.taskDefinitions so it raises no "unknown task type" warning. */
export const NEW_PROJECT_TASK_TYPE = 'devswitcher-newproject';

/** One template file written for scaffold-by-files creation (path relative to the
 *  new project folder `<folder>/<name>/`). */
export interface ProjectFile {
  relativePath: string;
  content: string;
}

/**
 * How an adapter scaffolds a new project (F20). Native tools return a `task` the
 * TaskRunner executes (cargo new / dotnet new); languages with no native scaffolder
 * return `files` the Orchestrator writes via workspace.fs (cmake / python, D-13 —
 * a documented exception to ADR-010 since no native tool exists for them).
 */
export type ProjectCreation =
  | { kind: 'task'; task: vscode.Task }
  | { kind: 'files'; files: ProjectFile[] };

// ─────────────────────────────────────────────────────────────────────────────
// §7. Invocation config overlay (ADR-011)
// Layer ③ config is stored per (projectId × profile) and injected at invocation
// time via language-specific mechanisms — the canonical file is never edited (v1).
// ─────────────────────────────────────────────────────────────────────────────

export type OptionValue = string | number | boolean | string[];

/**
 * The invocation overlay applied to one (project × profile). Never written to
 * the canonical file; folded into build/run tasks at invocation time.
 */
export interface InvocationConfig {
  compiler?: Record<string, OptionValue>; // catalog option id -> value (e.g. opt-level)
  linker?: Record<string, OptionValue>;
  outputDir?: string; // output location (e.g. CARGO_TARGET_DIR)
  env?: Record<string, string>; // environment variables (e.g. PYTHONPATH)
  runArgs?: string[]; // program run args (F16, promoted here)
  preBuild?: string[]; // commands to run before build/run (ShellExecution)
  postBuild?: string[]; // commands to run after build/run
}

/**
 * One catalog entry the settings page renders (ADR-012). An adapter declares
 * these; the UI knows only this shape (language-agnostic).
 */
export interface OptionSpec {
  id: string; // e.g. 'opt-level'
  category: string; // known: 'compiler' | 'linker' | 'output' | 'env' | 'buildEvent' | 'runArgs'
  label: string;
  description: string; // teaching text for developers unfamiliar with the option
  /** The bare value to enter in the field (e.g. 'lld') — shown as the input placeholder. */
  example: string;
  /**
   * Optional teaching hint showing how that value is injected, with `<value>` as a
   * placeholder (e.g. 'RUSTFLAGS=-C linker=<value>'). Kept separate from `example`
   * so users enter the bare value and never paste the injected form (which would
   * double the prefix). Shown in the muted help line, not the field.
   */
  injectsAs?: string;
  /** Optional link to the official docs for this option, shown in the help line. */
  docUrl?: string;
  type: 'enum' | 'bool' | 'int' | 'string' | 'stringList';
  allowedValues?: string[]; // dropdown values when type is 'enum'
  defaultValue?: OptionValue;
  injection: 'config' | 'env' | 'flag' | 'preTask' | 'postTask'; // how it is injected
}

// ─────────────────────────────────────────────────────────────────────────────
// §13. Diagnostics (F19 / DD-09) — Doctor's adapter-agnostic check model
// Adapters emit raw DiagnosticProbe[] (they own the vscode/exec calls); the pure
// core (core/diagnostics.ts) derives status + ordering into DiagnosticItem[], so
// Doctor itself stays adapter-agnostic (상세설계서 §13.5). The 3 automation tiers
// map to §13.2: 1 full-auto (install ext / rustup target), 2 semi (run OS install
// command), 3 guide-only (WSL/Docker).
// ─────────────────────────────────────────────────────────────────────────────

export type DiagnosticStatus = 'ok' | 'warn' | 'error' | 'info'; // ✅ / ⚠️ / ❌ / ℹ️
export type DiagnosticTier = 1 | 2 | 3;

/** How important a check is — drives status when the check is not satisfied. */
export type DiagnosticSeverity = 'critical' | 'optional' | 'info';

/** A resolution action the Doctor UI (TASK-017) can carry out. Adapter-agnostic. */
export type DiagnosticResolution =
  | { kind: 'installExtension'; extensionId: string } // tier 1
  | { kind: 'installTarget'; triple: string } // tier 1 (rustup target add, TASK-018)
  | { kind: 'runCommand'; command: string; args: string[] } // tier 2
  | { kind: 'openUrl'; url: string }; // tier 2/3 guide

/** A raw check emitted by an adapter (pure data — no vscode). */
export interface DiagnosticProbe {
  id: string; // stable id, e.g. 'cargo' | 'vadimcn.vscode-lldb'
  label: string; // display name, e.g. 'cargo', 'CodeLLDB'
  severity: DiagnosticSeverity;
  present: boolean; // installed / available?
  detail?: string; // version string or note
  tier: DiagnosticTier;
  resolution?: DiagnosticResolution; // how to fix when not present
}

/** A classified check the Doctor UI renders (status derived from the probe). */
export interface DiagnosticItem {
  id: string;
  label: string;
  status: DiagnosticStatus;
  detail?: string;
  tier: DiagnosticTier;
  resolution?: DiagnosticResolution; // dropped when status is 'ok' (nothing to fix)
}

// ─────────────────────────────────────────────────────────────────────────────
// §4 + §5 + §7. LanguageAdapter — the core contract
// All per-language differences hide behind this interface (ADR-003). Adding or
// changing an adapter never touches UI/orchestrator code.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How a build/run task will be used. `preview: true` — the settings page only shows the
 * command and never runs the task, so an adapter must not write anything for it (the VS
 * adapter's response files would otherwise keep every edited property value on disk,
 * R36-06) and may show placeholders for what it would write. Omitted = the task runs.
 */
export interface TaskOptions {
  preview?: boolean;
}

export interface LanguageAdapter {
  readonly id: string; // 'cargo' | 'cmake' | 'dotnet' | 'python'
  readonly displayName: string; // e.g. 'Rust (Cargo)'
  readonly actions: ActionCapabilities;
  readonly chips: ChipDescriptor[]; // status-bar chips; order = display order (ADR-003)
  readonly manifestGlobs: string[]; // detect/watch globs, e.g. ['**/Cargo.toml'] (F1·F17)
  /**
   * Extra watch-only globs (F17): files that are not manifests — they never create a
   * project — but whose edits make this adapter's cached metadata stale, e.g. CMake's
   * CMakePresets.json. Omitted = the manifests are the only inputs.
   */
  readonly watchGlobs?: string[];
  /**
   * Watch-only globs for files whose creation or deletion — not their edits — changes the
   * adapter's targets, e.g. Go's `.go` files (a new `cmd/x/main.go` is a new main package).
   * Change events are ignored, so ordinary saves never trigger a rescan.
   */
  readonly structureGlobs?: string[];
  readonly requiredExtensions: string[]; // required extension IDs (F14)

  /** F20 — whether this adapter can create a new project. v1: all four are true. */
  readonly canCreateProject: boolean;

  /** ADR-012 — option catalog this adapter contributes to the settings page. */
  readonly optionCatalog: OptionSpec[];

  /**
   * ADR-012 — settings-page categories this adapter supports (variable). Python
   * has no compiler/linker/output (the settings-page litmus, INV-2).
   */
  readonly configCategories: string[];

  /** Build ProjectInfo from glob matches (ADR-006). */
  listProjects(manifests: vscode.Uri[]): Promise<ProjectInfo[]>;

  // `config` is the active (project × profile) invocation overlay (§7). Passed
  // as an explicit argument (OQ-002, resolved 2026-08-15); the orchestrator
  // resolves it from PersistedState and hands it in.
  createBuildTask(project: ProjectInfo, sel: Selection, config: InvocationConfig, options?: TaskOptions): vscode.Task; // not called when actions.build === false (ADR-002)
  createRunTask(project: ProjectInfo, sel: Selection, config: InvocationConfig, options?: TaskOptions): vscode.Task; // injects config.runArgs (F16)
  createDebugConfig(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<vscode.DebugConfiguration>;
  resolveExecutable(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<string>; // resolve path before debug (ADR-005)

  /**
   * Optional async pre-step run before the (synchronous) build/run task and before the
   * debug build. Lets a two-stage toolchain do work the single-command build model can't
   * express — CMake configures here (`cmake -S -B -D…`, ADR-014) so the overlay -D flags
   * are injected before `cmake --build`. Adapters whose build is a single command
   * (cargo/dotnet/python) omit it. Throws (DevSwitcherError) on failure → the orchestrator
   * aborts the invocation. (interface_contract §4)
   */
  prepareInvocation?(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<void>;

  /**
   * Optional async step right before `createRunTask` — after prepareInvocation, the
   * pre-build events and the build that runRequiresBuild asks for. Lets an adapter whose
   * run path depends on the build's context look it up then, asynchronously, so the
   * synchronous createRunTask only reads a cache (the settings-page preview calls it on
   * every edit). The Visual Studio adapter evaluates TargetPath here (R32-02 · R32-03).
   * Throws (DevSwitcherError) on failure → the orchestrator aborts the run with that error.
   * Run Group members (non-debug) get the same call. (interface_contract §4)
   */
  prepareRun?(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<void>;

  /**
   * Optional pre-flight veto for run/debug (ADR-019). Returns a user-facing reason when
   * the action cannot apply to the current selection — CMake returns one when the picked
   * target is a library ("build-only", the Visual Studio behaviour) — and undefined to
   * proceed. The orchestrator shows the reason as an info toast and aborts, so adapters
   * decide *why* and the UI stays language-ignorant (INV-2). Called after required chips
   * are ensured and after prepareInvocation (metadata caches are warm).
   */
  validateAction?(
    action: 'run' | 'debug',
    project: ProjectInfo,
    sel: Selection,
    config: InvocationConfig,
  ): Promise<string | undefined>;

  /**
   * B-4 — the task that removes build *output* while leaving the build tree itself
   * configured (`cargo clean`, `cmake --build <dir> --target clean`, `msbuild /t:Clean`,
   * `dotnet clean`, `go clean`). Only called when `actions.clean` is true.
   *
   * Returns undefined when there is nothing to clean — most importantly when a CMake
   * project has no configured build tree yet. Cleaning must never *create* one: the
   * whole point of v1.2.1 was that DevSwitcher does not configure a project the user did
   * not ask it to build, and a clean command is not that request. The orchestrator
   * deliberately skips `prepareInvocation` on this path for the same reason.
   */
  createCleanTask?(
    project: ProjectInfo,
    sel: Selection,
    config: InvocationConfig,
    scopeId: string,
  ): Promise<vscode.Task | undefined>;

  /**
   * B-4 — the clean scopes this adapter can offer for this project and selection.
   *
   * Returning an empty list means there is nothing to clean right now — most importantly
   * a CMake project with no configured build tree. Cleaning must never *create* one: the
   * whole point of v1.2.1 was that DevSwitcher does not configure a project the user did
   * not ask it to build, and a clean request is not that request. The orchestrator
   * deliberately skips `prepareInvocation` on this path for the same reason.
   *
   * Only called when `actions.clean` is true.
   */
  cleanScopes?(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<CleanScope[]>;

  /**
   * B-4 — absolute paths of the build directories that can be deleted outright, the
   * counterpart to `createCleanTask`. Clean removes artifacts; this removes the tree,
   * which is what it takes to undo an in-source CMake build tree that should never have
   * been written (everything before v1.2.1 wrote them freely).
   *
   * Only called when `actions.clean` is true. An empty list means the adapter has no
   * deletable tree — Go builds into GOCACHE outside the project, and the Visual Studio
   * adapter deliberately declines to guess, since MSBuild output splits across
   * per-configuration and solution-level directories that cannot be derived reliably
   * (the DD-05 "no path guessing" rule).
   *
   * The returned paths are candidates, not permissions: `core/cleanPlan.ts` refuses
   * anything outside the workspace folder or equal to the project source directory
   * before a single byte is removed.
   */
  buildTreeDirs?(project: ProjectInfo, sel: Selection, config: InvocationConfig): Promise<BuildTreeDir[]>;

  /**
   * F20 — scaffold a default-template project. Native tools return a `task`
   * (cargo new / dotnet new console) the TaskRunner runs; languages without a
   * scaffolder return `files` the Orchestrator writes (cmake / python, D-13).
   * Either way ManifestWatcher (F17) picks up the new manifest.
   */
  createProject(target: NewProjectTarget): ProjectCreation;

  // Note: no canonical-file edit method. The extension never edits the user's build
  // files — that is a permanent invariant (ADR-013 / D-15, C-3 dropped). Persisting or
  // sharing settings goes through profile export/import (F12), and invocation overlays
  // are injected at call time (ADR-011), never written back to Cargo.toml et al.

  /** Invalidate cache on manifest change (F17). */
  invalidateCache(project?: ProjectInfo): void;

  /**
   * F19 — the diagnostic checks Doctor runs for this adapter (§13.5). The adapter
   * owns the vscode/exec probing (toolchain versions, extension presence); the pure
   * core classifies and orders the result. Stub adapters return [].
   */
  collectDiagnostics(): Promise<DiagnosticProbe[]>;
}

// ─────────────────────────────────────────────────────────────────────────────
// §9. Run Group (C-6 / MS-013 / ADR-015) — start several projects together in
// dependency order (e.g. auth → api → web). Each member is a long-lived `run`
// (a service); a member starts once every member it depends on has started, where
// "started" = its task process spawned (readiness = process spawn, ADR-015).
// Teardown terminates the started executions. Run-only in v1 (no build/debug
// members). The topological plan derivation is pure (core/runGroupPlan.ts).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A member's readiness gate (MS-018 / ADR-018). When set, the member counts as "ready"
 * for its dependents only after this probe passes within `timeoutMs` — not merely when its
 * process spawned. Omitted `readiness` = process-spawn readiness (ADR-015 default, backward
 * compatible). Adapter/UI stay language-agnostic: the UI edits this schema only; the probe
 * runs in the pure orchestration layer (INV-2 / BR-003).
 */
export type ReadinessProbe =
  | { kind: 'port'; port: number; timeoutMs: number } // ready when a TCP connect to 127.0.0.1 or [::1] on port succeeds
  | { kind: 'http'; url: string; expectStatus?: number; timeoutMs: number }; // ready when GET url returns expectStatus (default 200)

/**
 * One member of a run group — a detected project started as part of the group.
 * Members are `run` only (v1); a prior build is handled by the adapter's own
 * runRequiresBuild, not modelled here.
 */
export interface RunGroupMember {
  /** ProjectInfo.id of a detected project. Unique within a group (a service is started once). */
  projectId: string;
  /**
   * projectIds of sibling members that must start before this one (topological order).
   * Every id must reference another member of the same group; a self-dependency, a
   * dangling reference, or a cycle is rejected by validateGroup (core/runGroupPlan.ts).
   */
  dependsOn: string[];
  /**
   * Optional readiness gate (MS-018 / ADR-018). Absent = ready on process spawn (ADR-015).
   * Present = a dependent starts only after this port/HTTP probe passes within its timeout;
   * a probe that times out aborts the group start (like a failed start).
   */
  readiness?: ReadinessProbe;
  /**
   * Launch this member under the debugger instead of a plain run (MS-021 / ADR-020,
   * supersedes ADR-015's run-only members). Absent/false = run. The member's readiness
   * gate and teardown apply the same way (teardown stops the debug session).
   */
  debug?: boolean;
}

/** A named set of projects started together in dependency order (C-6, ADR-015). */
export interface RunGroup {
  /** Stable id (e.g. `group:<token>`) — the key for save/delete/getGroup. */
  id: string;
  name: string; // display name
  members: RunGroupMember[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Persisted state — workspaceState (Memento), no DB (data_model §2 / ADR-001)
// ─────────────────────────────────────────────────────────────────────────────

/** workspaceState key for the persisted selection + invocation overlay. */
export const PERSISTED_STATE_KEY = 'devSwitcher.state.v1';

/**
 * Persisted per-workspace state. Stores selections and invocation overlays only
 * — never the values themselves, which live in canonical files (ADR-007).
 */
export interface PersistedState {
  activeProjectId?: string;
  /** projectId -> (chipId -> value); includes the profile chip. */
  selections: Record<string, Record<string, ChipValue>>;
  /**
   * Layer ③ invocation overlay, keyed per (project × profile) (ADR-011).
   * projectId -> profileName -> overlay. profileName comes from
   * selections[projectId]['profile'].
   */
  invocation: Record<string, Record<string, InvocationConfig>>;
  /**
   * Run groups defined in this workspace (C-6 / MS-013). Additive field: state
   * persisted before MS-013 has no `groups`, so StateStore normalizes it to []
   * on load. Groups are workspace-local orchestration and are not part of the
   * profile export (F12) in v1.
   */
  groups: RunGroup[];
}

/** Schema version stamped into every exported profile file (F12). */
export const PROFILE_EXPORT_VERSION = 1;

/**
 * The `devswitcher.profile.json` export/import payload (F12, 상세설계서 §6.3).
 *
 * Deliberately mirrors PersistedState's two maps so a round-trip needs no shape
 * translation (C-4, resolved 2026-08-15). runArgs rides in its promoted home,
 * invocation[projectId][profile].runArgs (ADR-011) — not at the selection level
 * as the pre-ADR-011 design example showed. `activeProjectId` is intentionally
 * excluded: it is machine/session-specific and never shared across clones.
 */
export interface ProfileExport {
  version: number;
  exportedAt: string; // ISO 8601 timestamp
  /** projectId -> (chipId -> value); machine-independent projectIds (ADR-006). */
  selections: Record<string, Record<string, ChipValue>>;
  /** projectId -> profileName -> invocation overlay (ADR-011). */
  invocation: Record<string, Record<string, InvocationConfig>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Errors — defined in ./errors (vscode-free) and re-exported here so existing
// `import { DevSwitcherError } from '../core/types'` sites keep working. Boundary
// layers (cargoBridge) import from ./errors directly to stay unit-testable in
// plain Node — importing this file would pull in `vscode` at runtime.
// ─────────────────────────────────────────────────────────────────────────────

export { DevSwitcherError } from './errors';
