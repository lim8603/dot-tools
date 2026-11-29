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

  /** The action is over (or handed over to its running task). Idempotent. */
  release(): void {
    if (!this.released) {
      this.released = true;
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
