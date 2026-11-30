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

/** Launch tag → the project it was started for, only until the launch finds its session: from
 *  then on that session's id is the proof (R54-01 — a tag can be copied into another session's
 *  configuration; a session id VS Code makes new for every start). */
const launchedProjects = new Map<string, string>();

/** Session id → the project of the launch that found it by its tag. A child session (js-debug
 *  starts one under each launch) may not carry the tag; it is the same launch's through this.
 *  Kept after the session ended (R52-01): VS Code's Restart starts the same session again under
 *  the same id, and it is still that project's for Stop. One entry per launch. */
const claimedSessions = new Map<string, string>();

/** The project DevSwitcher started this session for — by the session found by its tag, or a
 *  parent of it, or by its tag while its launch still looks for it; never by its name (R44-01 ·
 *  R50-01: a name proves nothing, and Stop acts on what this answers). undefined when not ours. */
export function launchedProjectOf(session: vscode.DebugSession): string | undefined {
  for (let s: vscode.DebugSession | undefined = session; s !== undefined; s = s.parentSession) {
    const claimed = claimedSessions.get(s.id);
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
 * The launch's own session is the one carrying **its tag** (R44-01) — a configuration
 * attribute DevSwitcher adds, which VS Code hands back on `session.configuration`. A name can
 * change (a debugger's resolver may rename the session) and two launches can share one (two
 * folders with a project of the same name); the tag is unique. A child session (js-debug
 * starts one) inherits it, or hangs under the tagged one; the first tagged session counts.
 *
 * **No tag, no session** (R50-01 · R50-02). A configuration provider may rebuild the
 * configuration without attributes it does not know. Then nothing tells this launch's session
 * from any other: a session of the launch's exact name may be one started outside DevSwitcher
 * in the same moment, and the right to stop a session is never taken on a guess (finding it
 * by name — R46-01 · R48-01 — let a group's Stop, and then a project's Stop, end a session
 * that was not ours). The launch is `untracked`: the project is not held for a session whose
 * end cannot be known — a lock nothing would release — the user is told that Stop and a run
 * group cannot reach it, and a run group reports the member as untracked instead of as run.
 *
 * **A Restart is the same session** (R52-01). VS Code restarts a session it does not hand to
 * the adapter (debugpy, cppvsdbg) by ending it and starting it again under the same id and
 * configuration. The launch is over at the end — its handle is done, the project let go, as
 * before, and its terminate stops nothing more (R58-01) — but the session id stays this
 * project's, so the restarted session is still one
 * Stop and the Stop button know as the project's. The tag does not stay (R54-01): once the
 * launch found its session, a later session carrying the same tag under another id — the tag
 * copied into an outside configuration — is not this project's.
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
  let byTag: vscode.DebugSession | undefined; // the first session carrying this launch's tag
  let session: vscode.DebugSession | undefined; // the one settled on once startDebugging returned
  const ended = new Set<string>(); // sessions seen to end — one may end before we settle
  let over = false;
  /** Nothing more to watch: drop the subscriptions and the tag. Whose the found session is
   *  stays known, for its Restart (R52-01). */
  const close = (): void => {
    over = true;
    startSub.dispose();
    endSub.dispose();
    launchedProjects.delete(tag);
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
    if (!session && !byTag && launchTagOf(s) === tag) {
      byTag = s;
      claimedSessions.set(s.id, project.id);
      launchedProjects.delete(tag); // from here the session id is the proof (R54-01)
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
  session = byTag;
  const untracked = session === undefined;
  if (!session) {
    // No session carries the tag: its end cannot be known, so do not keep the project
    // waiting for it — and say so, rather than pass the start off as an end.
    void vscode.window.showWarningMessage(
      `DevSwitcher: cannot tell which debug session is ${project.name}'s (its debugger dropped DevSwitcher's tag) — the project is not held while it runs, and Stop or a run group cannot stop it.`,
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
      // EVERY session, including ones we don't own. A launch that is over stops nothing
      // either (R58-01): its session may have been restarted under the same id — a run this
      // launch no longer holds (R52-01 kept it the project's for Stop, not for this handle).
      // A group's teardown reaches handles long after their run ended (R48-02).
      if (session && !over) {
        void vscode.debug.stopDebugging(session);
      }
    },
  };
}
