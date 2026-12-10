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

/**
 * Run the plan. With no folder searched on its own this is the one `findFiles` call that
 * always shipped. Otherwise every file is taken from exactly one search: the one for the
 * folder that owns it — the innermost workspace folder holding it (`getWorkspaceFolder`).
 * A folder searched on its own may contain another workspace folder (nested folders), and
 * its RelativePattern search walks into it; those files belong to the inner folder, so they
 * are dropped there and come from the inner folder's own search — with its exclusions —
 * or from the shared one (R78-01: no duplicates, no inner exclusion bypassed).
 *
 * With a result cap each search is capped too, and the passes stop once enough is found.
 * A capped search whose results the owner check thins out is repeated uncapped (R78-02).
 */
async function findWithPlan(
  plan: ScanPlan,
  folders: readonly vscode.WorkspaceFolder[],
  glob: string,
  maxResults: number | undefined,
): Promise<vscode.Uri[]> {
  if (plan.own.length === 0) {
    return vscode.workspace.findFiles(glob, plan.shared.exclude, maxResults);
  }
  const ownerKey = (uri: vscode.Uri): string | undefined => vscode.workspace.getWorkspaceFolder(uri)?.uri.toString();
  const skipped = new Set(plan.shared.skipFolders.flatMap((i) => (folders[i] ? [folders[i].uri.toString()] : [])));
  const passes: { include: vscode.GlobPattern; exclude: string; keep: (uri: vscode.Uri) => boolean }[] = [];
  for (const own of plan.own) {
    const folder = folders[own.folder];
    if (folder) {
      const key = folder.uri.toString();
      passes.push({ include: new vscode.RelativePattern(folder, glob), exclude: own.exclude, keep: (uri) => ownerKey(uri) === key });
    }
  }
  // Every folder searched on its own → nothing is left for the shared search.
  if (skipped.size < folders.length) {
    passes.push({
      include: glob,
      exclude: plan.shared.exclude,
      keep: (uri) => {
        const owner = ownerKey(uri);
        return owner === undefined || !skipped.has(owner);
      },
    });
  }

  const found: vscode.Uri[] = [];
  const seen = new Set<string>();
  for (const pass of passes) {
    const need = maxResults === undefined ? undefined : maxResults - found.length;
    if (need !== undefined && need <= 0) {
      break;
    }
    let hits = await vscode.workspace.findFiles(pass.include, pass.exclude, need);
    let kept = hits.filter(pass.keep);
    if (need !== undefined && kept.length < need && hits.length >= need) {
      // The cap was spent on files another search owns — this search may hold more.
      hits = await vscode.workspace.findFiles(pass.include, pass.exclude);
      kept = hits.filter(pass.keep);
    }
    for (const uri of kept) {
      const key = uri.toString();
      if (!seen.has(key)) {
        seen.add(key);
        found.push(uri); // one at a time: spreading a huge result list overflows the stack (R78-02)
      }
    }
  }
  return maxResults === undefined ? found : found.slice(0, maxResults);
}
