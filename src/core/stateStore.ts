import type { Memento } from 'vscode';
import { PERSISTED_STATE_KEY } from './types';
import type { ChipValue, InvocationConfig, PersistedState, RunGroup, Selection } from './types';
import { reconcileValues, resolveActiveProject } from './stateReconcile';
import { applyIdMigrations, idMigrations, storedProjectIds, type MigrationTarget } from './projectIdMigration';

/**
 * StateStore — the workspaceState persistence wrapper (TASK-007, ADR-001 / 상세설계서 §6).
 *
 * Stores selections and the invocation overlay only, never the canonical values
 * themselves (ADR-007). Keyed by machine-independent projectId, so selections
 * survive across machines. The reconcile logic proper lives in stateReconcile.ts
 * (vscode-free, unit-tested); this shell owns the Memento I/O.
 */
export class StateStore {
  private state: PersistedState;

  constructor(private readonly memento: Memento) {
    // Normalize every field: state persisted before a field existed (e.g. `groups`,
    // added in MS-013) reads back without it, so default each map/list here rather
    // than sprinkling `?? []` at every call site.
    const stored = memento.get<PersistedState>(PERSISTED_STATE_KEY);
    this.state = {
      activeProjectId: stored?.activeProjectId,
      selections: stored?.selections ?? {},
      invocation: stored?.invocation ?? {},
      groups: stored?.groups ?? [],
    };
  }

  get activeProjectId(): string | undefined {
    return this.state.activeProjectId;
  }

  async setActiveProject(projectId: string | undefined): Promise<void> {
    this.state.activeProjectId = projectId;
    await this.persist();
  }

  /** The stored chip selection for a project (empty when none yet). */
  getSelection(projectId: string): Selection {
    return { projectId, values: this.state.selections[projectId] ?? {} };
  }

  getValue(projectId: string, chipId: string): ChipValue | undefined {
    return this.state.selections[projectId]?.[chipId];
  }

  /** Project ids with anything stored — a selection or an overlay (targets for reconcile).
   *  An overlay alone is a real state: a profile import may carry one without selections,
   *  and its profile keys still need renaming when chip ids change (R28-05). */
  getSelectedProjectIds(): string[] {
    return [...new Set([...Object.keys(this.state.selections), ...Object.keys(this.state.invocation)])];
  }

  async setValue(projectId: string, chipId: string, value: ChipValue): Promise<void> {
    const values = (this.state.selections[projectId] ??= {});
    values[chipId] = value;
    await this.persist();
  }

  /** Remove a chip's stored value so it returns to its unset state (e.g. architecture → default). */
  async clearValue(projectId: string, chipId: string): Promise<void> {
    const values = this.state.selections[projectId];
    if (values && chipId in values) {
      delete values[chipId];
      await this.persist();
    }
  }

  /** The (project × profile) invocation overlay (empty when none yet, ADR-011). */
  getInvocation(projectId: string, profile: string): InvocationConfig {
    return this.state.invocation[projectId]?.[profile] ?? {};
  }

  async setInvocation(projectId: string, profile: string, config: InvocationConfig): Promise<void> {
    const byProfile = (this.state.invocation[projectId] ??= {});
    byProfile[profile] = config;
    await this.persist();
  }

  // ── Run groups (C-6 / MS-013) ───────────────────────────────────────────────

  /** All run groups defined in this workspace (empty when none). */
  getGroups(): RunGroup[] {
    return this.state.groups;
  }

  getGroup(id: string): RunGroup | undefined {
    return this.state.groups.find((group) => group.id === id);
  }

  /** Insert a new group or replace an existing one with the same id. */
  async saveGroup(group: RunGroup): Promise<void> {
    const index = this.state.groups.findIndex((existing) => existing.id === group.id);
    if (index >= 0) {
      this.state.groups[index] = group;
    } else {
      this.state.groups.push(group);
    }
    await this.persist();
  }

  /** Remove a group by id (no-op when it doesn't exist). */
  async deleteGroup(id: string): Promise<void> {
    const next = this.state.groups.filter((group) => group.id !== id);
    if (next.length !== this.state.groups.length) {
      this.state.groups = next;
      await this.persist();
    }
  }

  /** A deep copy of the full persisted state — the source for a profile export (F12). */
  getState(): PersistedState {
    return structuredClone(this.state);
  }

  /**
   * Replace selections + invocation from a merged import (F12), keeping the current
   * `activeProjectId` (the import never carries one). The caller reconciles afterward
   * (orchestrator.refresh) to prune imported values the manifest no longer offers.
   */
  async importState(merged: PersistedState): Promise<void> {
    this.state = {
      activeProjectId: this.state.activeProjectId,
      selections: merged.selections,
      invocation: merged.invocation,
      groups: this.state.groups, // run groups are not part of the profile import (F12) — keep the current ones
    };
    await this.persist();
  }

  /**
   * Rename project ids the scan no longer knows to the ids they now have (R-3, ADR-025):
   * single ↔ multi-root naming moved them. Must run before reconcile, which would drop
   * the active project it cannot find. Returns how many ids moved.
   */
  async migrateProjectIds(projects: readonly MigrationTarget[]): Promise<number> {
    const migrations = idMigrations(storedProjectIds(this.state), projects);
    if (migrations.size === 0) {
      return 0;
    }
    this.state = applyIdMigrations(this.state, migrations);
    await this.persist();
    return migrations.size;
  }

  /**
   * Prune selection values missing from their chip's current items and resolve the
   * active project against the scan (상세설계서 §6.2). `validItems` maps
   * projectId -> chipId -> valid ids, gathered by the caller via listItems; a
   * project absent from it is kept as-is (a manifest may vanish briefly on a branch
   * switch). Returns the removed (projectId, chipId) pairs for a one-shot toast (E10).
   *
   * `aliases` (projectId -> chipId -> former id -> item id, from ChipItem.aliases) renames
   * a stored value instead of dropping it (ADR-026). The overlay is keyed by the profile
   * value (ADR-011), so a renamed profile carries its overlay along — unless the new
   * profile already has one of its own, which wins.
   *
   * NOTE: the 30-day GC of long-unused projects (§6.2) needs a lastUsed timestamp
   * not yet in PersistedState — deferred (a schema addition).
   */
  async reconcile(
    scannedIds: string[],
    validItems: Record<string, Record<string, string[]>>,
    aliases: Record<string, Record<string, Record<string, string>>> = {},
  ): Promise<Array<{ projectId: string; chipId: string }>> {
    const removed: Array<{ projectId: string; chipId: string }> = [];

    for (const [projectId, values] of Object.entries(this.state.selections)) {
      const valid = validItems[projectId];
      if (!valid) {
        continue; // not scanned this pass — keep as-is
      }
      const reconciled = reconcileValues(values, valid, aliases[projectId]);
      this.state.selections[projectId] = reconciled.values;
      for (const chipId of reconciled.removed) {
        removed.push({ projectId, chipId });
      }
    }

    // Overlays follow every renamed profile, not only the selected one (R26-06): a stored
    // `Retail` overlay must reach `Release` while `NativeDebug` → `Debug` is selected, or
    // picking Release later shows an empty overlay and the old one is unreachable.
    for (const [projectId, byProfile] of Object.entries(this.state.invocation)) {
      const profiles = validItems[projectId]?.profile;
      if (!profiles) {
        continue; // not scanned this pass — keep as-is
      }
      for (const [from, to] of Object.entries(aliases[projectId]?.profile ?? {})) {
        // Same rule as reconcileValues: only a former id that is no longer listed moves.
        if (profiles.includes(to) && !profiles.includes(from) && byProfile[from] && !byProfile[to]) {
          byProfile[to] = byProfile[from];
          delete byProfile[from];
        }
      }
    }

    this.state.activeProjectId = resolveActiveProject(this.state.activeProjectId, scannedIds);
    await this.persist();
    return removed;
  }

  private async persist(): Promise<void> {
    await this.memento.update(PERSISTED_STATE_KEY, this.state);
  }
}
