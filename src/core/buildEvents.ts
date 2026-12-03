import { dirname } from 'node:path';
import * as vscode from 'vscode';
import type { TaskRunner } from './taskRunner';
import type { ProjectInfo } from './types';

/**
 * Pre/post-build command execution (TASK-019, F21 / C-5 / 상세설계서 §7).
 *
 * These are arbitrary user commands, so — unlike the cargo invocation itself
 * (ProcessExecution, NFR-002) — they run through ShellExecution, the documented
 * NFR-002a exception. Each command becomes one Task the TaskRunner awaits, so a
 * failing pre-build command aborts the build with a real exit code.
 */
export type BuildEventPhase = 'pre' | 'post';

/** Task type of a pre/post-build command (declared in package.json taskDefinitions). */
export const BUILD_EVENT_TASK_TYPE = 'devswitcher-buildevent';

/** A ShellExecution task for one pre/post-build command, run in the project directory. */
export function createBuildEventTask(
  project: ProjectInfo,
  commandLine: string,
  phase: BuildEventPhase,
): vscode.Task {
  const task = new vscode.Task(
    // projectId lets Stop find a long-running pre/post-build command (orchestrator.stop).
    { type: BUILD_EVENT_TASK_TYPE, phase, projectId: project.id },
    project.workspaceFolder,
    `${phase}-build`,
    'DevSwitcher',
    new vscode.ShellExecution(commandLine, { cwd: dirname(project.manifestPath) }),
  );
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: false, panel: vscode.TaskPanelKind.Shared };
  return task;
}

/** Outcome of a build-event phase: ok, the command that failed and how, or cancelled
 *  (`cancelled()` became true before a command started — nothing failed). */
export type BuildEventsResult =
  | { ok: true }
  | { ok: false; commandLine: string; exitCode: number | undefined; cancelled?: false }
  | { ok: false; cancelled: true };

/**
 * Run a phase's commands in order on the project's lock, stopping at the first failure.
 * Shared by every flow that builds or runs (Build, Run, Debug, run-group members) so the
 * policy is one place (R-5): pre-build before anything builds or runs; post-build after
 * the flow's build step succeeded (Run: after the program exits successfully).
 * `cancelled` is checked before every command, so a Stop or a group cancel that lands as
 * one command finishes starts no further one (R38-02).
 * `endedIt` says whether a command that failed was ended by that Stop (default: `cancelled`).
 * A halt that does not end the running command — a group member's dependency that ended
 * (R70-01) — stops the next command but leaves a failure the command had of its own reported
 * as that failure.
 */
export async function runBuildEvents(
  taskRunner: TaskRunner,
  project: ProjectInfo,
  commands: string[] | undefined,
  phase: BuildEventPhase,
  cancelled: () => boolean = () => false,
  endedIt: () => boolean = cancelled,
): Promise<BuildEventsResult> {
  for (const commandLine of commands ?? []) {
    if (cancelled()) {
      return { ok: false, cancelled: true };
    }
    const result = await taskRunner.run(createBuildEventTask(project, commandLine, phase), project.id);
    if (!result.succeeded) {
      return endedIt() ? { ok: false, cancelled: true } : { ok: false, commandLine, exitCode: result.exitCode };
    }
  }
  // A cancel that landed as the last command finished is still a cancel: what follows the
  // phase (the build, the run) must not start.
  return cancelled() ? { ok: false, cancelled: true } : { ok: true };
}

/** The user-facing message for a failed build-event phase. */
export function describeBuildEventFailure(phase: BuildEventPhase, failure: { commandLine: string; exitCode: number | undefined }): string {
  return `${phase}-build command failed (exit ${failure.exitCode ?? 'unknown'}): ${failure.commandLine}`;
}
