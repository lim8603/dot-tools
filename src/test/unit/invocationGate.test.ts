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
  // probed it until its timeout. `idle` settles when the program ends, or the action is over.
  it('idle settles when the program ends, or when the action is released', async () => {
    const gate = new InvocationGate();
    const settled = (invocation: { idle: Promise<void> }): Promise<boolean> =>
      Promise.race([invocation.idle.then(() => true), new Promise<boolean>((r) => setImmediate(() => r(false)))]);
    const run = gate.claim('p', 'run')!;
    run.markRunning();
    assert.equal(await settled(run), false, 'running');
    run.markIdle();
    assert.equal(await settled(run), true, 'the program ended');
    run.release();
    const clean = gate.claim('p', 'clean')!;
    assert.equal(await settled(clean), false);
    clean.release();
    assert.equal(await settled(clean), true, 'released without a program');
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
