import * as vscode from 'vscode';
import type { ProjectInfo, StartedTask, TaskResult } from './types';

/**
 * Start a debug session and wrap it in the StartedTask shape a run task has, so whoever
 * started it knows when it is over (MS-021 / ADR-020, shared since R40-05): `ready` resolves
 * at once (the session started), `done` when the session terminates, `terminate` stops it.
 * Used by a single-project Debug and by a run-group Debug member alike, so both hold the
 * project until their session ends (ADR-027) — a debug session is not a task, so no task
 * lock covers it.
 *
 * The session is matched by its config name (`Debug <project>` — every adapter's naming),
 * captured from onDidStartDebugSession because startDebugging itself returns only a boolean.
 * undefined when the debugger did not start.
 */
export async function launchDebugSession(
  project: ProjectInfo,
  debugConfig: vscode.DebugConfiguration,
): Promise<StartedTask | undefined> {
  let session: vscode.DebugSession | undefined;
  let finishDone: () => void = () => {};
  const done = new Promise<TaskResult>((resolve) => {
    finishDone = () => resolve({ exitCode: undefined, succeeded: true });
  });
  const startSub = vscode.debug.onDidStartDebugSession((s) => {
    if (s.name === debugConfig.name && !session) {
      session = s;
      startSub.dispose();
    }
  });
  const endSub = vscode.debug.onDidTerminateDebugSession((s) => {
    if (session ? s.id === session.id : s.name === debugConfig.name) {
      startSub.dispose();
      endSub.dispose();
      finishDone();
    }
  });
  const started = await vscode.debug.startDebugging(project.workspaceFolder, debugConfig);
  if (!started) {
    startSub.dispose();
    endSub.dispose();
    return undefined;
  }
  return {
    lockKey: project.id,
    ready: Promise.resolve({ started: true }),
    done,
    terminate: () => {
      // No captured session (name mismatch — shouldn't happen) → nothing safe to stop:
      // stopDebugging(undefined) would kill EVERY session, including ones we don't own.
      if (session) {
        void vscode.debug.stopDebugging(session);
      }
    },
  };
}
