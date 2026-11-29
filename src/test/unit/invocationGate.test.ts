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
