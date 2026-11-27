import { strict as assert } from 'node:assert';
import { reconcileValues, resolveActiveProject } from '../../core/stateReconcile';

// ── reconcileValues (상세설계서 §6.2) ─────────────────────────────────────────

describe('reconcileValues', () => {
  it('keeps values still offered by the chip', () => {
    const result = reconcileValues(
      { profile: 'release', target: 'app' },
      { profile: ['dev', 'release'], target: ['app', 'helper'] },
    );
    assert.deepEqual(result.values, { profile: 'release', target: 'app' });
    assert.deepEqual(result.removed, []);
  });

  it('drops a single value no longer offered (e.g. a deleted profile)', () => {
    const result = reconcileValues({ profile: 'bench' }, { profile: ['dev', 'release'] });
    assert.deepEqual(result.values, {});
    assert.deepEqual(result.removed, ['profile']);
  });

  it('filters invalid ids out of a multiSelect value', () => {
    const result = reconcileValues({ features: ['gui', 'legacy'] }, { features: ['gui', 'metrics'] });
    assert.deepEqual(result.values, { features: ['gui'] });
    assert.deepEqual(result.removed, ['features']);
  });

  it('drops a once-populated multiSelect when nothing valid remains (falls back to default)', () => {
    const result = reconcileValues({ features: ['legacy'] }, { features: ['gui'] });
    assert.deepEqual(result.values, {});
    assert.deepEqual(result.removed, ['features']);
  });

  it('preserves an intentionally empty multiSelect (none / --no-default-features)', () => {
    const result = reconcileValues({ features: [] }, { features: ['default', 'gui'] });
    assert.deepEqual(result.values, { features: [] });
    assert.deepEqual(result.removed, []);
  });

  it('leaves a chip untouched when no valid list is provided (unreconcilable this pass)', () => {
    const result = reconcileValues(
      { profile: 'release', target: 'app' },
      { profile: ['dev', 'release'] }, // target intentionally absent
    );
    assert.deepEqual(result.values, { profile: 'release', target: 'app' });
    assert.deepEqual(result.removed, []);
  });

  // ChipItem.aliases (ADR-026): a VS solution member's platform list changed from the
  // project's names (Win32) to the solution's (x86).
  it('renames a former id to the item that aliases it instead of dropping it', () => {
    const result = reconcileValues(
      { architecture: 'Win32', profile: 'Debug' },
      { architecture: ['x64', 'x86'], profile: ['Debug', 'Release'] },
      { architecture: { Win32: 'x86' } },
    );
    assert.deepEqual(result.values, { architecture: 'x86', profile: 'Debug' });
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.renamed, [{ chipId: 'architecture', from: 'Win32', to: 'x86' }]);
  });

  it('a valid id is never renamed, and an alias to an unlisted item still drops', () => {
    const kept = reconcileValues({ architecture: 'x64' }, { architecture: ['x64', 'x86'] }, { architecture: { x64: 'x86' } });
    assert.deepEqual(kept.values, { architecture: 'x64' });
    assert.deepEqual(kept.renamed, []);
    const dropped = reconcileValues({ architecture: 'Win32' }, { architecture: ['x64'] }, { architecture: { Win32: 'x86' } });
    assert.deepEqual(dropped.values, {});
    assert.deepEqual(dropped.removed, ['architecture']);
  });

  it('renames inside a multiSelect and merges duplicates', () => {
    const result = reconcileValues({ features: ['old', 'gui'] }, { features: ['gui', 'metrics'] }, { features: { old: 'gui' } });
    assert.deepEqual(result.values, { features: ['gui'] });
    assert.deepEqual(result.removed, []);
  });
});

// ── resolveActiveProject (상세설계서 §3.3c) ───────────────────────────────────

describe('resolveActiveProject', () => {
  it('keeps the stored active project when it is still scanned', () => {
    assert.equal(resolveActiveProject('cargo:b', ['cargo:a', 'cargo:b']), 'cargo:b');
  });

  it('falls back to the first scanned project when the stored one is gone', () => {
    assert.equal(resolveActiveProject('cargo:x', ['cargo:a', 'cargo:b']), 'cargo:a');
  });

  it('returns undefined when nothing is scanned', () => {
    assert.equal(resolveActiveProject('cargo:a', []), undefined);
    assert.equal(resolveActiveProject(undefined, []), undefined);
  });
});
