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

/** Session id → the project of the live launch that took it as its own, whichever way it
 *  was found (its tag, or its name when the tag was lost — R46-01). */
const claimedSessions = new Map<string, string>();

/** Configuration name → how many launches of that name are still waiting for their session.
 *  A name names a session only when one launch waits for it (R48-01). */
const waitingByName = new Map<string, number>();

/** One more (+1) or one fewer (-1) launch waiting under this name. */
function countWaiting(name: string, delta: 1 | -1): void {
  const count = (waitingByName.get(name) ?? 0) + delta;
  if (count > 0) {
    waitingByName.set(name, count);
  } else {
    waitingByName.delete(name);
  }
}

/** Whether a live launch has taken this session or a session above it (its parent chain). */
function takenLine(session: vscode.DebugSession): boolean {
  for (let s: vscode.DebugSession | undefined = session; s !== undefined; s = s.parentSession) {
    if (claimedSessions.has(s.id)) {
      return true;
    }
  }
  return false;
}

/** The project DevSwitcher started this session for — by the launch that took it, or by its
 *  launch tag, never by its name alone (R44-01: Stop and the session list matched by name
 *  too). undefined when not ours. */
export function launchedProjectOf(session: vscode.DebugSession): string | undefined {
  for (let s: vscode.DebugSession | undefined = session; s !== undefined; s = s.parentSession) {
    const claimed = claimedSessions.get(s.id); // a child of a taken session is the same launch's
    if (claimed !== undefined) {
      return claimed;
    }
  }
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
 * Which session is the launch's own, in order:
 * 1. **Its tag** (R44-01) — a configuration attribute DevSwitcher adds, which VS Code hands
 *    back on `session.configuration`. A name can change (a debugger's resolver may rename the
 *    session) and two launches can share one (two folders with a project of the same name);
 *    the tag is unique. A child session (js-debug starts one) inherits it; the first counts.
 * 2. **Its name, when the tag was lost** (R46-01) — a configuration provider may rebuild the
 *    configuration without attributes it does not know. Then an untagged session of exactly
 *    the launch's name is taken, and only while this is the one launch waiting under that
 *    name (R48-01): a name is no proof of ownership once two launches could claim it, nor is
 *    VS Code's numbering of a repeated name (`Debug svc 2` may be another project's real
 *    name). Never a session another launch has taken, nor a child of one. A tagged session
 *    that starts later still wins over a name match.
 * 3. **Neither** — no session can be told to be this launch's (the tag dropped and the
 *    session renamed, or two launches of one name waiting at once). Its end cannot be known,
 *    so the project is not held for it — a lock nothing would release — and the handle says
 *    so (`untracked`): the user is told that Stop and a run group cannot reach the session,
 *    and a run group reports the member as untracked instead of as run (R48-01).
 *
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
  countWaiting(debugConfig.name, 1);
  let waiting = true;
  const stopWaiting = (): void => {
    if (waiting) {
      waiting = false;
      countWaiting(debugConfig.name, -1);
    }
  };
  let byTag: vscode.DebugSession | undefined; // the first session carrying this launch's tag
  let byName: vscode.DebugSession | undefined; // the first untaken, untagged one of its name
  let session: vscode.DebugSession | undefined; // the one settled on once startDebugging returned
  const ended = new Set<string>(); // sessions seen to end — one may end before we settle
  let over = false;
  const letGo = (s: vscode.DebugSession | undefined): void => {
    if (s && claimedSessions.get(s.id) === project.id) {
      claimedSessions.delete(s.id);
    }
  };
  /** Nothing more to watch: drop the subscriptions and whatever this launch had taken. */
  const close = (): void => {
    over = true;
    stopWaiting();
    startSub.dispose();
    endSub.dispose();
    launchedProjects.delete(tag);
    letGo(byTag);
    letGo(byName);
  };
  let finishDone: () => void = () => {};
  const done = new Promise<TaskResult>((resolve) => {
    finishDone = () => {
      if (!over) {
        close();
        resolve({ exitCode: undefined, succeeded: true });
      }
    };
  });
  const startSub = vscode.debug.onDidStartDebugSession((s) => {
    if (session || byTag) {
      return; // settled, or the tag already named the session exactly
    }
    const sTag = launchTagOf(s);
    if (sTag === tag) {
      byTag = s;
      claimedSessions.set(s.id, project.id);
      letGo(byName); // the name match was a guess; the tag is not
      byName = undefined;
    } else if (!byName && sTag === undefined && s.name === debugConfig.name && waitingByName.get(debugConfig.name) === 1 && !takenLine(s)) {
      // The name fallback (R46-01): exactly the launch's name, only while this launch alone
      // waits under it (R48-01), and only an untagged session that no launch has taken — nor
      // the parent above it: js-debug starts a child session under each launch's, and a
      // later launch must not take another launch's child for its own.
      byName = s;
      claimedSessions.set(s.id, project.id);
    }
  });
  const endSub = vscode.debug.onDidTerminateDebugSession((s) => {
    ended.add(s.id);
    if (session !== undefined && s.id === session.id) {
      finishDone();
    }
  });
  let started = false;
  try {
    started = await vscode.debug.startDebugging(project.workspaceFolder, tagged);
  } finally {
    if (!started) {
      close();
    }
  }
  if (!started) {
    return undefined;
  }
  stopWaiting();
  session = byTag ?? byName;
  const untracked = session === undefined;
  if (!session) {
    // Neither tag nor name found a session: its end cannot be known, so do not keep the
    // project waiting for it — and say so, rather than pass the start off as an end.
    void vscode.window.showWarningMessage(
      `DevSwitcher: cannot tell which debug session is ${project.name}'s (its debugger dropped DevSwitcher's tag, and its name does not tell it apart) — the project is not held while it runs, and Stop or a run group cannot stop it.`,
    );
    finishDone();
  } else if (ended.has(session.id)) {
    finishDone(); // it ended before startDebugging returned
  } else {
    startSub.dispose(); // settled: a later session (a child of this one) changes nothing
  }
  return {
    lockKey: project.id,
    ready: Promise.resolve({ started: true }),
    done,
    isRunning: () => !over && session !== undefined,
    untracked,
    terminate: () => {
      // No captured session → nothing safe to stop: stopDebugging(undefined) would kill
      // EVERY session, including ones we don't own.
      if (session) {
        void vscode.debug.stopDebugging(session);
      }
    },
  };
}
