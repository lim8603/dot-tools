/**
 * One action on one project at a time — Build, Run, Debug, Clean, Delete Build Tree, or a
 * run-group member starting — from its first step until it finished, or until the task it
 * started took over (R36-05 · R38-03).
 *
 * The TaskRunner's per-project lock only covers a running task; the steps before one
 * (preparing, checking, looking up a path, a picker) had no owner, so two entry points could
 * prepare the same project at once, and a stop flag kept per project could be cleared by
 * whichever action finished first — reviving one that had been stopped. Each action now
 * holds its own Invocation: the stop belongs to it, and nobody else can clear it.
 *
 * vscode-free on purpose (unit-tested in plain Node). The TaskRunner owns the one gate both
 * orchestrators share, as it already owns the task locks they share.
 */
export class Invocation {
  private stoppedFlag = false;
  private runningFlag = false;
  private released = false;

  constructor(
    readonly projectId: string,
    readonly kind: string,
    private readonly onRelease: (invocation: Invocation) => void,
  ) {}

  /** Stop was requested for this action: it starts nothing more. */
  get stopped(): boolean {
    return this.stoppedFlag;
  }

  stop(): void {
    this.stoppedFlag = true;
  }

  /**
   * The project's program is running under this action — a Run task or a debug session. A
   * run group treats such a project as already running and skips it (ADR-015's skip
   * semantics); anything else holding the project — a Build, a Clean, a preparation, a
   * post-build — makes the member wait for nobody and stop as busy (R40-04).
   */
  get running(): boolean {
    return this.runningFlag && this.isLive();
  }

  /**
   * The action has handed the project to its program. `isLive` reports, at the moment it is
   * asked, whether that program still runs — the task's or the session's own state, set in
   * the event that starts or ends it (R44-02 · R44-05). A flag cleared from a reaction to
   * the program's end left a tick in which the program was gone yet reported running, and a
   * run group skipped the project as ready in it.
   */
  markRunning(isLive: () => boolean = () => true): void {
    this.isLive = isLive;
    this.runningFlag = true;
  }

  /** The program ended — the action may still hold the project (its post-build), but there
   *  is nothing running to depend on any more (R44-02). */
  markIdle(): void {
    this.runningFlag = false;
    this.settleIdle();
  }

  private isLive: () => boolean = () => true;

  private idleFlag = false;

  private readonly idleListeners = new Set<() => void>();

  private settleIdle(): void {
    if (this.idleFlag) {
      return;
    }
    this.idleFlag = true;
    const listeners = [...this.idleListeners];
    this.idleListeners.clear();
    for (const listener of listeners) {
      listener();
    }
  }

  /**
   * Call `listener` once nothing of this action runs any more — its program ended (markIdle)
   * or the action is over (release); at once if that is already so. Whoever waits on the
   * program without owning it (another group's readiness check, R50-03) stops waiting then,
   * instead of at its timeout. Returns the way to stop listening: a check that finished first
   * lets go of its listener at once, not when a long-lived program ends (R52-03).
   */
  onIdle(listener: () => void): () => void {
    if (this.idleFlag) {
      listener();
      return () => {};
    }
    this.idleListeners.add(listener);
    return () => {
      this.idleListeners.delete(listener);
    };
  }

  /** The action is over — everything it started (task, debug session, post-build) has
   *  ended (R40-05 · R40-06). Idempotent. */
  release(): void {
    if (!this.released) {
      this.released = true;
      this.settleIdle();
      this.onRelease(this);
    }
  }
}

export class InvocationGate {
  private readonly active = new Map<string, Invocation>();

  /** Claim the project for one action; undefined while another holds it. Synchronous, so
   *  the check and the claim cannot be separated by an await. */
  claim(projectId: string, kind: string): Invocation | undefined {
    if (this.active.has(projectId)) {
      return undefined;
    }
    const invocation = new Invocation(projectId, kind, (released) => {
      if (this.active.get(projectId) === released) {
        this.active.delete(projectId);
      }
    });
    this.active.set(projectId, invocation);
    return invocation;
  }

  /** The action under way for the project, if any. */
  current(projectId: string): Invocation | undefined {
    return this.active.get(projectId);
  }
}
