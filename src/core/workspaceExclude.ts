import * as vscode from 'vscode';
import { planScan, type ScanPlan } from './scanExclude';

// The workspace scan's searches, read from settings. Its own module so adapters (VS's
// CMakeCache marker search) can share it without importing the registry, which imports
// every adapter.

/**
 * Build artifacts / VCS / tooling dirs never hold a source manifest we care about
 * (상세설계서 §8.2/§9). `.vscode-test` is the extension-test runner's downloaded VS Code —
 * a huge tree of bundled `package.json` files (built-in extensions, resources/app) that
 * would otherwise flood the Node switcher; it only exists in extension-dev workspaces but
 * is always non-project.
 */
const BUILTIN_EXCLUDE_DIRS = ['target', 'node_modules', '.git', '.vscode-test'];

/** Searches the workspace the way one scan does — see workspaceScan. */
export interface WorkspaceScan {
  /** Files matching `glob` (workspace-relative, as `findFiles` takes it), excluded per folder. */
  find(glob: string, maxResults?: number): Promise<vscode.Uri[]>;
}

/**
 * The searches for one scan pass: the built-in directories plus whatever
 * `devSwitcher.scan.exclude` adds (vendored trees, submodules, anything the user does not
 * want listed at all).
 *
 * `inspect()` rather than `get()` on purpose — exclusions are additive, so every level is
 * unioned. With `get()`, a workspace setting would override and silently discard the
 * user's personal rules (see core/scanExclude.ts).
 *
 * Folder levels are read **per workspace folder**, with the folder's uri as the resource
 * scope. `inspect()` without a resource leaves `workspaceFolderValue` undefined in a
 * multi-root workspace, so until 1.3.1 a folder's `.vscode/settings.json` did nothing at
 * all — VS Code only said so on hover. The setting also has to be declared
 * `scope: "resource"` in package.json, or VS Code refuses the folder level outright.
 *
 * A folder's own patterns apply inside that folder only (TASK-083 — until 1.6 they were
 * unioned into the one workspace-wide search, so `ignored` set in folder B also hid
 * folder A's `ignored/`). Folders that declare none share one search, so the common case
 * costs what it always did (planScan).
 *
 * Settings are read once, here: they cannot change mid-pass, and a scan asks once per
 * adapter manifest glob.
 */
export function workspaceScan(): WorkspaceScan {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const inspected = vscode.workspace.getConfiguration('devSwitcher').inspect<string[]>('scan.exclude');
  const folderLevels = folders.map(
    (folder) =>
      vscode.workspace.getConfiguration('devSwitcher', folder.uri).inspect<string[]>('scan.exclude')
        ?.workspaceFolderValue,
  );
  const plan = planScan(BUILTIN_EXCLUDE_DIRS, inspected?.globalValue, inspected?.workspaceValue, folderLevels);
  return { find: (glob, maxResults) => findWithPlan(plan, folders, glob, maxResults) };
}

async function findWithPlan(
  plan: ScanPlan,
  folders: readonly vscode.WorkspaceFolder[],
  glob: string,
  maxResults: number | undefined,
): Promise<vscode.Uri[]> {
  const skipped = new Set(plan.shared.skipFolders.flatMap((i) => (folders[i] ? [folders[i].uri.toString()] : [])));
  const inSkipped = (uri: vscode.Uri): boolean => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder !== undefined && skipped.has(folder.uri.toString());
  };
  const found: vscode.Uri[] = [];
  // Every folder searched on its own → nothing is left for the shared search.
  if (skipped.size < Math.max(folders.length, 1)) {
    // A result cap would count files the skip then drops, so cap only an unfiltered search.
    const shared = await vscode.workspace.findFiles(glob, plan.shared.exclude, skipped.size === 0 ? maxResults : undefined);
    found.push(
      ...(skipped.size === 0
        ? shared
        : shared.filter((uri) => !inSkipped(uri))),
    );
  }
  for (const own of plan.own) {
    const folder = folders[own.folder];
    if (folder) {
      found.push(...(await vscode.workspace.findFiles(new vscode.RelativePattern(folder, glob), own.exclude, maxResults)));
    }
  }
  return maxResults === undefined ? found : found.slice(0, maxResults);
}
