import { strict as assert } from 'node:assert';
import * as vscode from 'vscode';
import { nodeAdapter } from '../../adapters/node/nodeAdapter';
import { AdapterRegistry } from '../../core/adapterRegistry';
import { folderRelative, projectRelPath } from '../../core/projectPath';
import { workspaceScan } from '../../core/workspaceExclude';

/**
 * Multi-root host (fixtures/multiroot: folders `alpha` and `beta`, each with a root
 * package.json). Covers what the single-root suite cannot: project-id identity across
 * folders (R-3, ADR-025) and a folder-level `devSwitcher.scan.exclude` (v1.3.1, D-27).
 */
describe('multi-root workspace', () => {
  let alpha: vscode.WorkspaceFolder;
  let beta: vscode.WorkspaceFolder;

  before(() => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    assert.equal(folders.length, 2, 'the multi-root fixture opens two folders');
    [alpha, beta] = folders;
  });

  it('gives each folder’s root manifest its own project id (ADR-025)', async () => {
    const projects = await nodeAdapter.listProjects([
      vscode.Uri.joinPath(alpha.uri, 'package.json'),
      vscode.Uri.joinPath(beta.uri, 'package.json'),
    ]);
    assert.deepEqual(projects.map((p) => p.id), ['node:alpha/package.json', 'node:beta/package.json']);
    assert.deepEqual(projects.map((p) => p.workspaceFolder.name), ['alpha', 'beta']);
  });

  it('maps a prefixed id path back inside its folder', () => {
    const rel = projectRelPath(vscode.Uri.joinPath(beta.uri, 'sub', 'CMakeLists.txt'));
    assert.equal(rel, 'beta/sub/CMakeLists.txt');
    assert.equal(folderRelative(rel, beta), 'sub/CMakeLists.txt');
  });

  // beta/.vscode/settings.json excludes `ignored`; alpha has an `ignored/` folder too.
  it('honours scan.exclude set in one folder’s .vscode/settings.json (D-27) — inside that folder only (TASK-083)', async () => {
    const found = await workspaceScan().find('**/package.json');
    const rels = found.map((uri) => projectRelPath(uri)).sort();
    assert.deepEqual(rels, ['alpha/ignored/package.json', 'alpha/package.json', 'beta/package.json']);
  });

  it('the registry scan lists alpha’s ignored/ project and not beta’s', async () => {
    const projects = await new AdapterRegistry([nodeAdapter]).scan();
    assert.deepEqual(projects.map((p) => p.id).sort(), [
      'node:alpha/ignored/package.json',
      'node:alpha/package.json',
      'node:beta/package.json',
    ]);
  });

  it('a capped search (Doctor’s presence check) still finds a match', async () => {
    const hits = await workspaceScan().find('**/package.json', 1);
    assert.equal(hits.length, 1);
  });
});
