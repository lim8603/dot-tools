import { strict as assert } from 'node:assert';
import { InvocationGate } from '../../core/invocationGate';

// R36-05 · R38-03: one action per project across every entry point, each with its own stop.
describe('InvocationGate', () => {
  it('holds one action per project; another project is free', () => {
    const gate = new InvocationGate();
    const run = gate.claim('p', 'run');
    assert.ok(run);
    assert.equal(gate.claim('p', 'clean'), undefined, 'a Clean is turned away while the Run holds the project');
    assert.equal(gate.claim('p', 'group'), undefined, 'so is a run-group member');
    assert.ok(gate.claim('q', 'run'), 'another project is free');
    assert.equal(gate.current('p'), run);
  });

  it('a stop belongs to its action: the next action starts unstopped', () => {
    const gate = new InvocationGate();
    const first = gate.claim('p', 'run')!;
    first.stop();
    assert.equal(first.stopped, true);
    first.release();
    const second = gate.claim('p', 'run')!;
    assert.equal(second.stopped, false);
  });

  // R40-04: only an action whose program runs (a Run task, a debug session) is "running" —
  // what a run group may skip as ready; a Build or a Clean holding the project is not.
  it('an action is running only once it says so', () => {
    const gate = new InvocationGate();
    const build = gate.claim('p', 'build')!;
    assert.equal(build.running, false);
    build.release();
    const run = gate.claim('p', 'run')!;
    run.markRunning();
    assert.equal(gate.current('p')?.running, true);
    // R44-02: the program exited, the post-build runs — still held, no longer running.
    run.markIdle();
    assert.equal(gate.current('p'), run);
    assert.equal(run.running, false);
  });

  // R44-02 (#042): the program's own state is read when asked — no tick in which a program
  // that already ended still reports running.
  it('a running action follows its program at once', () => {
    const gate = new InvocationGate();
    const run = gate.claim('p', 'run')!;
    let live = false;
    run.markRunning(() => live);
    assert.equal(run.running, false, 'not spawned yet');
    live = true;
    assert.equal(run.running, true);
    live = false;
    assert.equal(run.running, false, 'ended — before anyone calls markIdle');
  });

  // R50-03: another group checking a program it skipped had no word of the program's end and
  // probed it until its timeout. onIdle calls back when the program ends, or the action is over.
  it('onIdle calls back when the program ends, or when the action is released — once', () => {
    const gate = new InvocationGate();
    const run = gate.claim('p', 'run')!;
    run.markRunning();
    let calls = 0;
    run.onIdle(() => calls++);
    assert.equal(calls, 0, 'running');
    run.markIdle();
    assert.equal(calls, 1, 'the program ended');
    run.release();
    assert.equal(calls, 1, 'not again on release');
    let late = 0;
    run.onIdle(() => late++);
    assert.equal(late, 1, 'a listener added once idle is called at once');
    const clean = gate.claim('p', 'clean')!;
    let cleaned = 0;
    clean.onIdle(() => cleaned++);
    clean.release();
    assert.equal(cleaned, 1, 'released without a program');
  });

  // R52-03: a check that finished stayed attached to a long-lived program until it ended.
  it('R52-03: a listener that stopped listening is let go and never called', () => {
    const gate = new InvocationGate();
    const run = gate.claim('p', 'run')!;
    run.markRunning();
    let calls = 0;
    const stopListening = run.onIdle(() => calls++);
    stopListening();
    assert.equal((run as unknown as { idleListeners: Set<unknown> }).idleListeners.size, 0, 'let go at once');
    run.markIdle();
    assert.equal(calls, 0);
  });

  it('a late release of a finished action never frees the project from the one holding it now', () => {
    const gate = new InvocationGate();
    const first = gate.claim('p', 'run')!;
    first.release();
    const second = gate.claim('p', 'clean')!;
    first.release(); // again, late
    assert.equal(gate.current('p'), second);
    assert.equal(gate.claim('p', 'run'), undefined);
    second.release();
    assert.equal(gate.current('p'), undefined);
  });
});
