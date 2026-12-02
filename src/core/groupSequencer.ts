import type { AbortLike } from './readiness';

/**
 * groupSequencer — pure (vscode-free) layer-by-layer start sequencing for a run group
 * (TASK-037, C-6 / MS-013 / ADR-015). The order comes from planGroupExecution's layers;
 * the actual member start is injected as `startMember`, so the sequencing — start a
 * layer in parallel, await readiness, advance, and tear down on failure — is unit-
 * testable with fakes and knows nothing about vscode or adapters.
 */

/** A started member the sequencer can wait on and stop. Produced by the injected starter. */
export interface MemberHandle {
  /** Resolves when the member is ready — its process spawned (ADR-015) and, if the member
   *  declares one, its readiness probe passed (MS-018 / ADR-018) — or `started:false` when
   *  it fails to start / times out / is cancelled. */
  ready: Promise<{ started: boolean }>;
  /** Whether the member is still ready now — for a member that must stay up for its
   *  dependents (a service behind a readiness gate, or another group's program this group
   *  skipped). Asked right before a member that depends on it starts, by that member before
   *  each step it starts (R58-01 follow-up), and again once that member is ready: one that ended while a sibling, a later layer or that member was still
   *  coming up is not ready for it (R50-03 · R52-02 · R54-02 · R56-01). Absent: its readiness holds once given (a member without a gate may be one-shot
   *  — ADR-015's spawn readiness). */
  stillReady?(): boolean;
  /** Stop the member (used to tear down already-started members on abort). */
  terminate(): void;
}

/** The outcome of sequencing a group's start. */
export interface SequenceOutcome {
  /** Members that became ready, in start order. */
  started: string[];
  /** true when a member failed to start and the started ones were torn down. */
  aborted: boolean;
  /** The member that failed to start (set only when aborted). */
  failed?: string;
  /** true when `failed` had been ready but ended before a member that depends on it started
   *  or became ready (R50-03 · R54-02 · R56-01), or while that member was still on its way to
   *  start (R58-01 follow-up). */
  ended?: boolean;
}

/**
 * Start a group's members layer by layer. Within a layer every member starts in
 * parallel; the next layer starts only once the whole current layer is ready, so a
 * dependent never starts before the members it depends on (ADR-015). If a member
 * throws while starting or reports `started:false`, every member started so far is
 * terminated (reverse order) and the run aborts.
 *
 * `startMember` performs the real work (resolve project/adapter, optional build, start
 * the run task) and returns a MemberHandle; a throw means that member could not start.
 *
 * `signal` (MS-018 / ADR-018) cancels the start: checked before each layer so a cancel
 * between layers stops before the next one begins. A cancel during a layer's readiness
 * wait surfaces as a member reporting `started:false` (the injected readiness gate honours
 * the same signal), which aborts and tears down like any failed start.
 *
 * `dependencies` (a member → the members it depends on, the group's `dependsOn`) scopes the
 * check made right before a layer starts and again once it is ready (R54-02 · R56-01): a
 * member a member of that layer depends on must still be ready (`stillReady`) — it may have
 * ended while a later layer came up (R50-03 · R52-02), or while this one did. A member nothing about to start depends on is not asked: a branch of the
 * group that does not need it goes on. Without `dependencies`, every earlier member counts.
 *
 * Each member is also handed `dependenciesUp` (R58-01 follow-up): whether what it depends on
 * is still ready right now. The member asks it before every step that starts something — its
 * pre-build commands, its build, the program itself — and starts nothing more once a
 * dependency has ended, rather than starting and being torn down. The member then throws; the
 * group fails on the ended dependency, as for the checks around the layer.
 */
export async function sequenceGroup(
  layers: string[][],
  startMember: (projectId: string, dependenciesUp: () => boolean) => Promise<MemberHandle>,
  signal?: AbortLike,
  dependencies?: ReadonlyMap<string, readonly string[]>,
): Promise<SequenceOutcome> {
  const handles: MemberHandle[] = [];
  const started: string[] = [];
  const ready = new Map<string, MemberHandle>(); // members of earlier layers, all were ready

  const teardown = (): void => {
    for (const handle of [...handles].reverse()) {
      handle.terminate();
    }
  };
  const dependsOn = (projectId: string): string[] =>
    dependencies ? [...(dependencies.get(projectId) ?? [])] : [...ready.keys()];
  const failedOn = (projectId: string): SequenceOutcome => {
    teardown();
    return { started: started.filter((id) => id !== projectId), aborted: true, failed: projectId, ended: true };
  };

  for (const layer of layers) {
    if (signal?.aborted) {
      teardown();
      return { started, aborted: true };
    }
    // What this layer depends on must still be up — right before it starts, and again once it
    // is ready (R56-01: its members prepare, build and probe for a while, and what they need
    // may end meanwhile; the last layer has no next one to catch it). A member that answered
    // ready may have ended while a sibling or a later layer came up (R50-03 · R52-02). Only
    // what this layer depends on (R54-02).
    const needed = dependencies ? new Set(layer.flatMap((id) => dependencies.get(id) ?? [])) : new Set(ready.keys());
    const lost = (): SequenceOutcome | undefined => {
      for (const projectId of needed) {
        if (ready.get(projectId)?.stillReady?.() === false) {
          return failedOn(projectId);
        }
      }
      return undefined;
    };
    // A dependency a member of this layer found ended on its way to start (R58-01 follow-up).
    let endedOnTheWay: string | undefined;
    const upFor = (projectId: string) => (): boolean => {
      for (const dependency of dependsOn(projectId)) {
        if (ready.get(dependency)?.stillReady?.() === false) {
          endedOnTheWay ??= dependency;
          return false;
        }
      }
      return true;
    };
    const lostBefore = lost();
    if (lostBefore) {
      return lostBefore;
    }
    // Start every member in this layer concurrently. A throw becomes an undefined slot.
    const startedLayer = await Promise.all(
      layer.map(async (projectId) => {
        try {
          return { projectId, handle: await startMember(projectId, upFor(projectId)) };
        } catch {
          return { projectId, handle: undefined as MemberHandle | undefined };
        }
      }),
    );

    // Track every sibling that did start BEFORE judging failure: a member listed after the
    // failed one is already running, and teardown can only stop what `handles` holds.
    for (const { handle } of startedLayer) {
      if (handle) {
        handles.push(handle);
      }
    }
    const failedStart = startedLayer.find((entry) => !entry.handle);
    if (failedStart && endedOnTheWay !== undefined) {
      return failedOn(endedOnTheWay); // the cause is the dependency that ended, not the member
    }
    if (failedStart) {
      teardown();
      return { started, aborted: true, failed: failedStart.projectId };
    }

    // Advance only when the whole layer is ready.
    const readiness = await Promise.all(startedLayer.map((entry) => entry.handle!.ready));
    for (let i = 0; i < readiness.length; i++) {
      if (!readiness[i].started) {
        teardown();
        return { started, aborted: true, failed: startedLayer[i].projectId };
      }
      started.push(startedLayer[i].projectId);
      ready.set(startedLayer[i].projectId, startedLayer[i].handle!);
    }
    const lostWhileStarting = lost();
    if (lostWhileStarting) {
      return lostWhileStarting;
    }
  }

  // A cancel during the last layer that no readiness gate saw (members without a probe
  // report ready at spawn) is still a cancel: checked once more before reporting success,
  // as before every layer (R34-03).
  if (signal?.aborted) {
    teardown();
    return { started, aborted: true };
  }
  return { started, aborted: false };
}
