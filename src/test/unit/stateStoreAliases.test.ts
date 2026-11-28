import { strict as assert } from 'node:assert';
import type { Memento } from 'vscode';
import { StateStore } from '../../core/stateStore';
import { PERSISTED_STATE_KEY, type PersistedState } from '../../core/types';

/** In-memory workspaceState stand-in (StateStore only needs get/update). */
class MemoryMemento implements Memento {
  private readonly data = new Map<string, unknown>();
  keys(): readonly string[] {
    return [...this.data.keys()];
  }
  get<T>(key: string, defaultValue?: T): T | undefined {
    return this.data.has(key) ? (this.data.get(key) as T) : defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.parse(JSON.stringify(value)));
  }
}

const ID = 'vs:app/app.vcxproj';

async function storeWith(state: Omit<PersistedState, 'groups' | 'activeProjectId'>): Promise<StateStore> {
  const memento = new MemoryMemento();
  await memento.update(PERSISTED_STATE_KEY, { activeProjectId: ID, groups: [], ...state });
  return new StateStore(memento);
}

/**
 * R26-06 (session #026) — a VS member's profile chip moved from the project's names
 * (NativeDebug, Retail) to the solution's (Debug, Release). Every overlay keyed by a former
 * name has to follow, not just the one of the selected profile: otherwise picking Release
 * later shows an empty overlay and the Retail one is unreachable.
 */
describe('StateStore.reconcile — overlays follow every aliased profile (R26-06)', () => {
  const valid = { [ID]: { profile: ['Debug', 'Release'] } };
  const aliases = { [ID]: { profile: { NativeDebug: 'Debug', Retail: 'Release' } } };

  it('moves the overlay of an unselected former profile too', async () => {
    const store = await storeWith({
      selections: { [ID]: { profile: 'NativeDebug' } },
      invocation: {
        [ID]: {
          NativeDebug: { compiler: { msbuildProperties: ['A=debug'] } },
          Retail: { compiler: { msbuildProperties: ['A=retail'] } },
        },
      },
    });
    await store.reconcile([ID], valid, aliases);
    assert.equal(store.getValue(ID, 'profile'), 'Debug');
    assert.deepEqual(store.getInvocation(ID, 'Debug').compiler, { msbuildProperties: ['A=debug'] });
    assert.deepEqual(store.getInvocation(ID, 'Release').compiler, { msbuildProperties: ['A=retail'] });
    assert.deepEqual(store.getInvocation(ID, 'Retail'), {}, 'the former key is gone');
  });

  it('an overlay already under the new name wins and the former one stays', async () => {
    const store = await storeWith({
      selections: { [ID]: { profile: 'Debug' } },
      invocation: {
        [ID]: {
          Release: { compiler: { msbuildProperties: ['A=new'] } },
          Retail: { compiler: { msbuildProperties: ['A=old'] } },
        },
      },
    });
    await store.reconcile([ID], valid, aliases);
    assert.deepEqual(store.getInvocation(ID, 'Release').compiler, { msbuildProperties: ['A=new'] });
    assert.deepEqual(store.getInvocation(ID, 'Retail').compiler, { msbuildProperties: ['A=old'] });
  });

  // R28-05: a profile import may carry overlays without selections. Such a project must be
  // among the reconcile targets (Orchestrator.gatherValidItems walks getSelectedProjectIds),
  // or its overlays never follow a renamed profile.
  it('an overlay-only project is a reconcile target and its overlays move', async () => {
    const store = await storeWith({
      selections: {},
      invocation: { [ID]: { Retail: { compiler: { msbuildProperties: ['A=retail'] } } } },
    });
    assert.deepEqual(store.getSelectedProjectIds(), [ID]);
    await store.reconcile([ID], valid, aliases);
    assert.deepEqual(store.getInvocation(ID, 'Release').compiler, { msbuildProperties: ['A=retail'] });
    assert.deepEqual(store.getInvocation(ID, 'Retail'), {});
    assert.equal(store.getValue(ID, 'profile'), undefined, 'no selection is invented');
  });

  it('leaves a project that was not scanned this pass alone', async () => {
    const store = await storeWith({
      selections: { [ID]: { profile: 'NativeDebug' } },
      invocation: { [ID]: { Retail: { compiler: { msbuildProperties: ['A=retail'] } } } },
    });
    await store.reconcile([ID], {}, aliases);
    assert.deepEqual(store.getInvocation(ID, 'Retail').compiler, { msbuildProperties: ['A=retail'] });
  });
});
