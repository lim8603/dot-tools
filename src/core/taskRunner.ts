import * as vscode from 'vscode';
import { DevSwitcherError } from './errors';
import { InvocationGate } from './invocationGate';
import type { StartedTask, StartResult, TaskResult } from './types';

/**
 * TaskRunner — executes a vscode.Task and waits for its exit code (TASK-010, DD-02 /
 * 상세설계서 §7.1).
 *
 * The adapter builds the Task object; running, awaiting, and reading the exit code
 * belong here. A per-lock (project) guard rejects a second concurrent run so one
 * project can't launch overlapping builds (E9). Uses the process-end event, not the
 * task-end event, so the exit code is available.
 *
 * Two primitives share the lock: `run` awaits process exit (build/run/debug, one-shot);
 * `start` returns a handle that resolves on process spawn without awaiting exit, for a
 * run group's long-lived services (C-6 / MS-013 / ADR-015).
 */
export class TaskRunner {
  private readonly running = new Set<string>();
  /** How to stop the task each lock key's run is on — one asked for, spawned or not (R62-01). */
  private readonly stops = new Map<string, () => void>();

  /** The one-action-per-project gate both orchestrators share — it covers the steps before
   *  a task, as `running` covers the task itself (R38-03). */
  readonly invocations = new InvocationGate();

  /** Whether a run is in flight for this lock key (a project id). */
  isRunning(lockKey: string): boolean {
    return this.running.has(lockKey);
  }

  /**
   * Stop the task this lock key's run is on, whether or not its process has spawned yet
   * (R62-01). Returns whether there was one. Stop goes through here rather than only through
   * `vscode.tasks.taskExecutions`: a task asked for but not spawned yet is one VS Code cannot
   * end ("Task to terminate not found") — the stop is kept and made again at the spawn.
   */
  stopTask(lockKey: string): boolean {
    const stop = this.stops.get(lockKey);
    stop?.();
    return stop !== undefined;
  }

  async run(task: vscode.Task, lockKey: string): Promise<TaskResult> {
    if (this.running.has(lockKey)) {
      throw new DevSwitcherError('TASK_ALREADY_RUNNING', `A task is already running for ${lockKey}.`);
    }
    this.running.add(lockKey);
    try {
      const { execution, stop } = await this.execute(task, lockKey);
      return await new Promise<TaskResult>((resolve) => {
        const subs: vscode.Disposable[] = [];
        const finish = (result: TaskResult): void => {
          stop.over();
          for (const sub of subs) {
            sub.dispose();
          }
          resolve(result);
        };
        subs.push(
          vscode.tasks.onDidStartTaskProcess((event) => {
            if (event.execution === execution) {
              stop.spawned();
            }
          }),
        );
        // Normal path: the process exits and carries the exit code.
        subs.push(
          vscode.tasks.onDidEndTaskProcess((event) => {
            if (event.execution === execution) {
              finish({ exitCode: event.exitCode, succeeded: event.exitCode === 0 });
            }
          }),
        );
        // Fallback: the task ends without ever spawning a process (e.g. blocked by an
        // untrusted workspace, or cancelled). onDidEndTaskProcess would never fire, so
        // without this the run would hang forever — stuck spinner and a held lock.
        subs.push(
          vscode.tasks.onDidEndTask((event) => {
            if (event.execution === execution) {
              finish({ exitCode: undefined, succeeded: false });
            }
          }),
        );
      });
    } finally {
      this.running.delete(lockKey);
      this.stops.delete(lockKey);
    }
  }

  /**
   * Ask VS Code for `task` with its stop in place from the request on (R64-02). Until VS Code
   * answers there is no execution to end: a stop that comes meanwhile is noted and made as
   * soon as the execution is in hand — and kept until the spawn (R62-01). The caller drops
   * the lock key's stop when the run is over, or when the request fails.
   */
  private async execute(task: vscode.Task, lockKey: string): Promise<{ execution: vscode.TaskExecution; stop: KeptStop }> {
    let asked = false;
    this.stops.set(lockKey, () => {
      asked = true;
    });
    const execution = await vscode.tasks.executeTask(task);
    const stop = keptStop(execution);
    this.stops.set(lockKey, stop.request);
    if (asked) {
      stop.request();
    }
    return { execution, stop };
  }

  /**
   * Start a long-lived task for a run group (C-6 / ADR-015). Unlike `run`, this does
   * not await exit: the returned handle's `ready` resolves when the process spawns (the
   * group's readiness signal), so a group can start the next member. The per-project
   * lock is held for the task's whole lifetime and released when the process exits or
   * `terminate()` is called. Throws when the lock is already held (E9).
   */
  async start(task: vscode.Task, lockKey: string): Promise<StartedTask> {
    if (this.running.has(lockKey)) {
      throw new DevSwitcherError('TASK_ALREADY_RUNNING', `A task is already running for ${lockKey}.`);
    }
    this.running.add(lockKey);

    let execution: vscode.TaskExecution;
    let stop: KeptStop;
    try {
      ({ execution, stop } = await this.execute(task, lockKey));
    } catch (error) {
      // never entered the running state — release the lock and its stop
      this.running.delete(lockKey);
      this.stops.delete(lockKey);
      throw error;
    }

    const subs: vscode.Disposable[] = [];
    let spawned = false;
    let ended = false;
    let settleReady!: (result: StartResult) => void;
    let readySettled = false;
    const ready = new Promise<StartResult>((resolve) => {
      settleReady = (result: StartResult): void => {
        if (!readySettled) {
          readySettled = true;
          resolve(result);
        }
      };
    });

    const done = new Promise<TaskResult>((resolve) => {
      const finish = (result: TaskResult, started: boolean): void => {
        ended = true;
        stop.over();
        settleReady({ started }); // no-op if readiness already resolved
        for (const sub of subs) {
          sub.dispose();
        }
        this.running.delete(lockKey);
        this.stops.delete(lockKey);
        resolve(result);
      };
      subs.push(
        // Readiness (ADR-015): the process spawned — the group may start dependents. One
        // stopped before it spawned is stopped now, and is not ready (R62-01).
        vscode.tasks.onDidStartTaskProcess((event) => {
          if (event.execution === execution) {
            spawned = true;
            settleReady({ started: !stop.spawned() });
          }
        }),
        // The service exited (or was terminated) — release the lock, carry the exit code.
        vscode.tasks.onDidEndTaskProcess((event) => {
          if (event.execution === execution) {
            finish({ exitCode: event.exitCode, succeeded: event.exitCode === 0 }, true);
          }
        }),
        // The task ended without ever spawning a process (untrusted workspace / cancelled):
        // it never became ready, so resolve readiness as not-started.
        vscode.tasks.onDidEndTask((event) => {
          if (event.execution === execution) {
            finish({ exitCode: undefined, succeeded: false }, false);
          }
        }),
      );
    });

    return {
      lockKey,
      ready,
      done,
      isRunning: () => spawned && !ended,
      // Kept until the spawn (R62-01), nothing once over (R60-01) — see keptStop. A group's
      // teardown reaches handles long after their run ended (R48-02); the debug handle keeps
      // the same rule (R58-01).
      terminate: stop.request,
    };
  }
}

/** A task's stop, as `keptStop` makes it. */
type KeptStop = { request(): void; spawned(): boolean; over(): void };

/**
 * A task's stop that holds until its process spawns and does nothing once the task is over.
 * VS Code ends a task by its id. A task asked for but not spawned yet is not found then
 * ("Task to terminate not found"), so a stop asked for before the spawn was lost and the
 * program ran on (R62-01) — it is made again at the spawn. After the end, the id may be a later
 * run's of the same task definition, one this run no longer holds (R60-01).
 */
function keptStop(execution: vscode.TaskExecution): KeptStop {
  let asked = false;
  let over = false;
  return {
    request: () => {
      if (!over) {
        asked = true;
        execution.terminate();
      }
    },
    /** The process spawned: stops it again if a stop came first. Returns whether one did. */
    spawned: () => {
      if (asked && !over) {
        execution.terminate();
      }
      return asked;
    },
    over: () => {
      over = true;
    },
  };
}
