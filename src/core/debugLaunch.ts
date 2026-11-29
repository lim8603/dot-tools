import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ProjectInfo, StartedTask, TaskResult } from './types';

/** The configuration attribute that ties a debug session to the launch that started it. */
const LAUNCH_TAG = '__devSwitcherLaunch';

/** The launch tag a session's configuration carries, if DevSwitcher started it. */
export function launchTagOf(session: vscode.DebugSession): string | undefined {
  const tag: unknown = (session.configuration as Record<string, unknown>)[LAUNCH_TAG];
  return typeof tag === 'string' ? tag : undefined;
}

/** Launch tag → the project it was started for, while the launch is live. */
const launchedProjects = new Map<string, string>();

/** The project DevSwitcher started this session for — by its launch tag, never its name
 *  (R44-01: Stop and the session list matched by name too). undefined when not ours. */
export function launchedProjectOf(session: vscode.DebugSession): string | undefined {
  const tag = launchTagOf(session);
  return tag === undefined ? undefined : launchedProjects.get(tag);
}

/**
 * Start a debug session and wrap it in the StartedTask shape a run task has, so whoever
 * started it knows when it is over (MS-021 / ADR-020, shared since R40-05): `ready` resolves
 * at once (the session started), `done` when the session terminates, `terminate` stops it.
 * Used by a single-project Debug and by a run-group Debug member alike, so both hold the
 * project until their session ends (ADR-027) — a debug session is not a task, so no task
 * lock covers it.
 *
 * The session is found by a tag of its own (R44-01), not by its name: a configuration
 * attribute DevSwitcher adds, which VS Code hands back on `session.configuration`. A name
 * can change (a debugger's resolver may rename the session) and two launches can share one
 * (two folders with a project of the same name) — matching by it left a lock held after
 * its session ended, or released one whose session still ran. A child session of the
 * launch (js-debug starts one) inherits the tag; only the first session counts.
 * undefined when the debugger did not start; subscriptions never outlive a failed start
 * (R44-03 — a rejected startDebugging left them behind).
 */
export async function launchDebugSession(
  project: ProjectInfo,
  debugConfig: vscode.DebugConfiguration,
): Promise<StartedTask | undefined> {
  const tag = randomUUID();
  const tagged: vscode.DebugConfiguration = { ...debugConfig, [LAUNCH_TAG]: tag };
  launchedProjects.set(tag, project.id);
  let session: vscode.DebugSession | undefined;
  let finishDone: () => void = () => {};
  const done = new Promise<TaskResult>((resolve) => {
    finishDone = () => {
      launchedProjects.delete(tag);
      resolve({ exitCode: undefined, succeeded: true });
    };
  });
  const startSub = vscode.debug.onDidStartDebugSession((s) => {
    if (!session && launchTagOf(s) === tag) {
      session = s;
      startSub.dispose();
    }
  });
  const endSub = vscode.debug.onDidTerminateDebugSession((s) => {
    if (session !== undefined && s.id === session.id) {
      endSub.dispose();
      finishDone();
    }
  });
  let started = false;
  try {
    started = await vscode.debug.startDebugging(project.workspaceFolder, tagged);
  } finally {
    if (!started) {
      startSub.dispose();
      endSub.dispose();
      launchedProjects.delete(tag);
    }
  }
  if (!started) {
    return undefined;
  }
  if (!session) {
    // Started, yet no session carried the tag (a debugger that drops unknown attributes):
    // its end cannot be known, so do not keep the project waiting for it.
    startSub.dispose();
    endSub.dispose();
    finishDone();
  }
  return {
    lockKey: project.id,
    ready: Promise.resolve({ started: true }),
    done,
    terminate: () => {
      // No captured session → nothing safe to stop: stopDebugging(undefined) would kill
      // EVERY session, including ones we don't own.
      if (session) {
        void vscode.debug.stopDebugging(session);
      }
    },
  };
}
