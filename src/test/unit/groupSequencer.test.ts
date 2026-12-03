import { strict as assert } from 'node:assert';
import { sequenceGroup, type MemberHandle } from '../../core/groupSequencer';

// A controllable member: records start/terminate and exposes a gate to resolve readiness.
interface Gate {
  resolve(result: { started: boolean }): void;
}

function harness() {
  const events: string[] = [];
  const gates = new Map<string, Gate>();
  const throwFor = new Set<string>();

  const startMember = async (projectId: string): Promise<MemberHandle> => {
    events.push(`start:${projectId}`);
    if (throwFor.has(projectId)) {
      throw new Error(`boom:${projectId}`);
    }
    let resolve!: (result: { started: boolean }) => void;
    const ready = new Promise<{ started: boolean }>((r) => {
      resolve = r;
    });
    gates.set(projectId, { resolve });
    return { ready, terminate: () => events.push(`term:${projectId}`) };
  };

  return { events, gates, throwFor, startMember };
}

// Let queued microtasks/promise callbacks run so intermediate state is observable.
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('sequenceGroup', () => {
  it('starts a single layer and reports it started', async () => {
    const h = harness();
    const run = sequenceGroup([['a']], h.startMember);
    await settle();
    h.gates.get('a')!.resolve({ started: true });
    assert.deepEqual(await run, { started: ['a'], aborted: false });
  });

  it('starts a dependent layer only after the previous layer is ready', async () => {
    const h = harness();
    const run = sequenceGroup([['a'], ['b']], h.startMember);
    await settle();
    assert.deepEqual(h.events, ['start:a']); // b must wait for a's readiness

    h.gates.get('a')!.resolve({ started: true });
    await settle();
    assert.deepEqual(h.events, ['start:a', 'start:b']);

    h.gates.get('b')!.resolve({ started: true });
    assert.deepEqual(await run, { started: ['a', 'b'], aborted: false });
  });

  it('starts every member of a layer in parallel', async () => {
    const h = harness();
    const run = sequenceGroup([['a', 'b', 'c']], h.startMember);
    await settle();
    // all three started before any resolves
    assert.deepEqual(h.events.sort(), ['start:a', 'start:b', 'start:c']);

    for (const id of ['a', 'b', 'c']) {
      h.gates.get(id)!.resolve({ started: true });
    }
    assert.deepEqual((await run).started, ['a', 'b', 'c']);
  });

  it('aborts and tears down started members when one is not ready', async () => {
    const h = harness();
    const run = sequenceGroup([['a'], ['b']], h.startMember);
    await settle();
    h.gates.get('a')!.resolve({ started: true });
    await settle();
    h.gates.get('b')!.resolve({ started: false }); // b failed to become ready

    const outcome = await run;
    assert.equal(outcome.aborted, true);
    assert.equal(outcome.failed, 'b');
    assert.deepEqual(outcome.started, ['a']);
    assert.ok(h.events.includes('term:a')); // the started member was stopped
    assert.ok(h.events.includes('term:b'));
  });

  it('aborts and tears down when a member throws while starting', async () => {
    const h = harness();
    h.throwFor.add('b');
    const run = sequenceGroup([['a'], ['b']], h.startMember);
    await settle();
    h.gates.get('a')!.resolve({ started: true });

    const outcome = await run;
    assert.equal(outcome.aborted, true);
    assert.equal(outcome.failed, 'b');
    assert.deepEqual(outcome.started, ['a']);
    assert.ok(h.events.includes('term:a')); // already-started member rolled back
  });

  it('tears down a sibling that started after a member of the same layer threw', async () => {
    const h = harness();
    h.throwFor.add('api');
    const outcome = await sequenceGroup([['api', 'worker']], h.startMember);
    assert.equal(outcome.failed, 'api');
    // worker sits after the failed member in the layer, yet it is running and must stop.
    assert.ok(h.events.includes('term:worker'));
  });

  // MS-018 / ADR-018: a cancel between layers stops before the next layer starts, and the
  // members started so far are torn down.
  it('does not start the next layer when the signal aborts, and tears down (MS-018)', async () => {
    const h = harness();
    const signal = { aborted: false };
    const run = sequenceGroup([['a'], ['b']], h.startMember, signal);
    await settle();
    assert.deepEqual(h.events, ['start:a']);

    signal.aborted = true; // user cancels while a is ready-waiting
    h.gates.get('a')!.resolve({ started: true });

    const outcome = await run;
    assert.equal(outcome.aborted, true);
    assert.deepEqual(outcome.started, ['a']);
    assert.ok(!h.events.includes('start:b'), 'the next layer must not start after cancel');
    assert.ok(h.events.includes('term:a')); // started member rolled back on cancel
  });

  // R34-03: a member without a readiness probe reports ready at spawn, so a cancel during the
  // last layer reached no gate — the group reported success and kept running.
  it('R34-03: a cancel during the last layer still aborts and tears down', async () => {
    const h = harness();
    const signal = { aborted: false };
    const run = sequenceGroup([['a'], ['b']], h.startMember, signal);
    await settle();
    h.gates.get('a')!.resolve({ started: true });
    await settle();
    signal.aborted = true; // cancelled while b was starting
    h.gates.get('b')!.resolve({ started: true }); // no probe: ready anyway
    const outcome = await run;
    assert.equal(outcome.aborted, true);
    assert.deepEqual(h.events, ['start:a', 'start:b', 'term:b', 'term:a']);
  });

  // R50-03: a member that answered ready, then ended while a sibling of its layer was still
  // coming up, let the next layer start on a member that was gone.
  it('R50-03: a member that ended after it was ready, before its layer was done, aborts the group', async () => {
    const events: string[] = [];
    const ready = new Map<string, (result: { started: boolean }) => void>();
    let aAlive = true;
    const startMember = async (projectId: string): Promise<MemberHandle> => {
      events.push(`start:${projectId}`);
      return {
        ready: new Promise((resolve) => ready.set(projectId, resolve)),
        stillReady: projectId === 'a' ? () => aAlive : undefined,
        terminate: () => events.push(`term:${projectId}`),
      };
    };
    const run = sequenceGroup([['a', 'x'], ['b']], startMember);
    await settle();
    ready.get('a')!({ started: true });
    await settle();
    aAlive = false; // a ended while x was still coming up
    ready.get('x')!({ started: true });
    const outcome = await run;
    assert.deepEqual(outcome, { started: ['x'], aborted: true, failed: 'a', ended: true });
    assert.ok(!events.includes('start:b'), `b must not start on a member that is gone: ${events.join(', ')}`);
    assert.ok(events.includes('term:x'), 'the started sibling is torn down');
  });

  // R52-02: only the layer just judged was checked — a service of an earlier layer that ended
  // while a later layer came up still let a member that depends on it start.
  it('R52-02: a member of an earlier layer that ended before the next layer starts aborts the group', async () => {
    const events: string[] = [];
    const ready = new Map<string, (result: { started: boolean }) => void>();
    let aAlive = true;
    const startMember = async (projectId: string): Promise<MemberHandle> => {
      events.push(`start:${projectId}`);
      return {
        ready: new Promise((resolve) => ready.set(projectId, resolve)),
        stillReady: projectId === 'a' ? () => aAlive : undefined,
        terminate: () => events.push(`term:${projectId}`),
      };
    };
    const run = sequenceGroup([['a'], ['b'], ['c']], startMember);
    await settle();
    ready.get('a')!({ started: true });
    await settle();
    aAlive = false; // a ended while b was coming up
    ready.get('b')!({ started: true });
    const outcome = await run;
    assert.deepEqual(outcome, { started: ['b'], aborted: true, failed: 'a', ended: true });
    assert.ok(!events.includes('start:c'), `c (which may depend on a) must not start: ${events.join(', ')}`);
    assert.ok(events.includes('term:b'), 'b is torn down');
  });

  // R54-02: checking every earlier layer stopped a branch that never needed the member that
  // ended, and tore down what it had started. Only what the next members depend on counts.
  for (const zNeedsA of [false, true]) {
    it(`R54-02: a gated member that ended stops ${zNeedsA ? 'a member that depends on it' : 'nothing that does not depend on it'}`, async () => {
      const events: string[] = [];
      const ready = new Map<string, (result: { started: boolean }) => void>();
      let aAlive = true;
      const startMember = async (projectId: string): Promise<MemberHandle> => {
        events.push(`start:${projectId}`);
        return {
          ready: new Promise((resolve) => ready.set(projectId, resolve)),
          stillReady: projectId === 'a' ? () => aAlive : undefined,
          terminate: () => events.push(`term:${projectId}`),
        };
      };
      // a and x first; y needs x; z needs y (and a, in the second case).
      const dependencies = new Map<string, string[]>([
        ['a', []],
        ['x', []],
        ['y', ['x']],
        ['z', zNeedsA ? ['y', 'a'] : ['y']],
      ]);
      const run = sequenceGroup([['a', 'x'], ['y'], ['z']], startMember, undefined, dependencies);
      await settle();
      ready.get('a')!({ started: true });
      ready.get('x')!({ started: true });
      await settle();
      aAlive = false; // a ended while y was coming up
      ready.get('y')!({ started: true });
      await settle();
      if (zNeedsA) {
        assert.deepEqual(await run, { started: ['x', 'y'], aborted: true, failed: 'a', ended: true });
        assert.ok(!events.includes('start:z'), `z needs a: ${events.join(', ')}`);
      } else {
        ready.get('z')!({ started: true });
        assert.deepEqual(await run, { started: ['a', 'x', 'y', 'z'], aborted: false });
        assert.ok(!events.some((e) => e.startsWith('term:')), `nothing torn down: ${events.join(', ')}`);
      }
    });
  }

  // R56-01: the dependency was checked only before its dependent started — the dependent then
  // prepared and built for a while, its dependency ended meanwhile, and as the last layer it
  // left the group reporting success with the member running.
  it('R56-01: a dependency that ends while its dependent (the last layer) comes up fails the group', async () => {
    const events: string[] = [];
    const ready = new Map<string, (result: { started: boolean }) => void>();
    let aAlive = true;
    const startMember = async (projectId: string): Promise<MemberHandle> => {
      events.push(`start:${projectId}`);
      return {
        ready: new Promise((resolve) => ready.set(projectId, resolve)),
        stillReady: projectId === 'a' ? () => aAlive : undefined,
        terminate: () => events.push(`term:${projectId}`),
      };
    };
    const dependencies = new Map<string, string[]>([
      ['a', []],
      ['b', ['a']],
    ]);
    const run = sequenceGroup([['a'], ['b']], startMember, undefined, dependencies);
    await settle();
    ready.get('a')!({ started: true });
    await settle();
    assert.ok(events.includes('start:b'), 'a was up when b started');
    aAlive = false; // a ended while b prepared
    ready.get('b')!({ started: true });
    assert.deepEqual(await run, { started: ['b'], aborted: true, failed: 'a', ended: true });
    assert.ok(events.includes('term:b'), `b is torn down, not left running: ${events.join(', ')}`);
  });

  // R58-01 follow-up: R56-01 caught the ended dependency only once the dependent was ready —
  // the dependent had started (and left traces) by then. Each member now asks, on its way to
  // start, whether what it depends on is still up; one that finds it ended starts nothing.
  it('R58-01 follow-up: a member that finds its dependency ended on its way starts nothing, and the group fails on the dependency', async () => {
    const events: string[] = [];
    const ready = new Map<string, (result: { started: boolean }) => void>();
    const onTheWay = new Map<string, () => void>(); // the member prepares until the test lets it go
    let aAlive = true;
    const startMember = async (projectId: string, dependenciesUp: () => boolean): Promise<MemberHandle> => {
      events.push(`prepare:${projectId}`);
      await new Promise<void>((resolve) => onTheWay.set(projectId, resolve));
      if (!dependenciesUp()) {
        throw new Error(`${projectId}: dependency ended`);
      }
      events.push(`start:${projectId}`);
      return {
        ready: new Promise((resolve) => ready.set(projectId, resolve)),
        stillReady: projectId === 'a' ? () => aAlive : undefined,
        terminate: () => events.push(`term:${projectId}`),
      };
    };
    const dependencies = new Map<string, string[]>([
      ['a', []],
      ['b', ['a']],
    ]);
    const run = sequenceGroup([['a'], ['b']], startMember, undefined, dependencies);
    await settle();
    onTheWay.get('a')!();
    await settle();
    ready.get('a')!({ started: true });
    await settle();
    assert.ok(events.includes('prepare:b'), 'a was up when b began');
    aAlive = false; // a ended while b prepared
    onTheWay.get('b')!();
    assert.deepEqual(await run, { started: [], aborted: true, failed: 'a', ended: true });
    assert.ok(!events.includes('start:b'), `b never started: ${events.join(', ')}`);
    assert.ok(events.includes('term:a'), `what did start is torn down: ${events.join(', ')}`);
  });

  // R70-02: a dependent's readiness probe was waited out to its timeout after the service it
  // depends on had ended, and the dependent was named as the cause. The end now stops the wait
  // at once and names the service.
  it('R70-02: a dependency that ends while its dependent is probed stops the wait and is the cause', async () => {
    const events: string[] = [];
    let aAlive = true;
    const aEnd = new Set<() => void>();
    const startMember = async (projectId: string): Promise<MemberHandle> => {
      events.push(`start:${projectId}`);
      return projectId === 'a'
        ? {
            ready: Promise.resolve({ started: true }),
            stillReady: () => aAlive,
            onEnd: (listener) => {
              aEnd.add(listener);
              return () => aEnd.delete(listener);
            },
            terminate: () => events.push('term:a'),
          }
        : { ready: new Promise(() => {}), terminate: () => events.push(`term:${projectId}`) }; // b's probe never passes
    };
    const dependencies = new Map<string, string[]>([
      ['a', []],
      ['b', ['a']],
    ]);
    const run = sequenceGroup([['a'], ['b']], startMember, undefined, dependencies);
    await settle();
    assert.ok(events.includes('start:b'), 'b started and is being probed');
    assert.equal(aEnd.size, 1, 'the wait listens for a');
    aAlive = false;
    for (const listener of [...aEnd]) {
      listener();
    }
    assert.deepEqual(await run, { started: [], aborted: true, failed: 'a', ended: true });
    assert.ok(events.includes('term:b') && events.includes('term:a'), `torn down: ${events.join(', ')}`);
    assert.equal(aEnd.size, 0, 'stopped listening');
  });

  // R70-02: without an end notice, a probe that fails with the dependency already ended still
  // names the dependency, not the dependent.
  it('R70-02: a dependent that fails its probe after its dependency ended names the dependency', async () => {
    let aAlive = true;
    let failB!: () => void;
    const startMember = async (projectId: string): Promise<MemberHandle> =>
      projectId === 'a'
        ? { ready: Promise.resolve({ started: true }), stillReady: () => aAlive, terminate: () => {} }
        : { ready: new Promise((resolve) => (failB = () => resolve({ started: false }))), terminate: () => {} };
    const dependencies = new Map<string, string[]>([
      ['a', []],
      ['b', ['a']],
    ]);
    const run = sequenceGroup([['a'], ['b']], startMember, undefined, dependencies);
    await settle();
    aAlive = false;
    failB(); // b's probe times out
    assert.deepEqual(await run, { started: [], aborted: true, failed: 'a', ended: true });
  });

  // R70-02: a dependent that fails its probe while its dependency is still up is the cause, as
  // before; the wait's listener is let go once the layer is judged.
  it('R70-02: a dependent that fails its probe with its dependency up is still the cause', async () => {
    const listening = new Set<() => void>();
    const startMember = async (projectId: string): Promise<MemberHandle> =>
      projectId === 'a'
        ? {
            ready: Promise.resolve({ started: true }),
            stillReady: () => true,
            onEnd: (listener) => {
              listening.add(listener);
              return () => listening.delete(listener);
            },
            terminate: () => {},
          }
        : { ready: Promise.resolve({ started: false }), terminate: () => {} };
    const outcome = await sequenceGroup([['a'], ['b']], startMember, undefined, new Map<string, string[]>([['a', []], ['b', ['a']]]));
    assert.deepEqual(outcome, { started: ['a'], aborted: true, failed: 'b' });
    assert.equal(listening.size, 0, 'stopped listening');
  });

  // R54-02's scope holds on the way too: a member asks only about what it depends on.
  it('R58-01 follow-up: a member does not stop for an ended member it does not depend on', async () => {
    const asked: Record<string, boolean> = {};
    let aAlive = true;
    const startMember = async (projectId: string, dependenciesUp: () => boolean): Promise<MemberHandle> => {
      if (projectId === 'z') {
        aAlive = false; // a ends just as z (which needs only x) is on its way
      }
      asked[projectId] = dependenciesUp();
      return { ready: Promise.resolve({ started: true }), stillReady: projectId === 'a' ? () => aAlive : undefined, terminate: () => {} };
    };
    const dependencies = new Map<string, string[]>([
      ['a', []],
      ['x', []],
      ['z', ['x']],
    ]);
    const outcome = await sequenceGroup([['a', 'x'], ['z']], startMember, undefined, dependencies);
    assert.equal(asked.z, true, 'z depends on x only');
    assert.deepEqual(outcome, { started: ['a', 'x', 'z'], aborted: false });
  });

  // ADR-015: a member without a gate is ready at its spawn — it may be one-shot (a migration)
  // and end before its dependents start. No stillReady, no check.
  it('R50-03: a member with no stillReady (one-shot) that ended still lets its dependents start', async () => {
    const h = harness();
    const run = sequenceGroup([['a', 'x'], ['b']], h.startMember);
    await settle();
    h.gates.get('a')!.resolve({ started: true });
    h.gates.get('x')!.resolve({ started: true });
    await settle();
    h.gates.get('b')!.resolve({ started: true });
    assert.deepEqual(await run, { started: ['a', 'x', 'b'], aborted: false });
  });

  it('aborts before starting anything when the signal is already aborted (MS-018)', async () => {
    const h = harness();
    const outcome = await sequenceGroup([['a']], h.startMember, { aborted: true });
    assert.equal(outcome.aborted, true);
    assert.deepEqual(outcome.started, []);
    assert.deepEqual(h.events, []); // nothing started
  });
});
