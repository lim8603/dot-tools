import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

  // R78-01: a workspace folder inside another. beta is searched on its own (it declares
  // `ignored`), so its RelativePattern search walks into the inner folder too.
  describe('a workspace folder nested inside one searched on its own (R78-01)', () => {
    let nest: string;
    let workspaceFile: string;
    let workspaceText: string;

    before(async function () {
      this.timeout(30000);
      workspaceFile = vscode.workspace.workspaceFile!.fsPath;
      workspaceText = readFileSync(workspaceFile, 'utf8');
      nest = join(beta.uri.fsPath, `nest-${Date.now().toString(36)}`);
      const inner = join(nest, 'inner');
      mkdirSync(join(inner, '.vscode'), { recursive: true });
      mkdirSync(join(inner, 'inner-rule'));
      writeFileSync(join(inner, 'package.json'), '{ "name": "inner" }\n');
      writeFileSync(join(inner, 'inner-rule', 'package.json'), '{ "name": "inner-excluded" }\n');
      writeFileSync(join(inner, '.vscode', 'settings.json'), '{ "devSwitcher.scan.exclude": ["inner-rule"] }\n');
      const added = new Promise<void>((resolve) => {
        const sub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
          sub.dispose();
          resolve();
        });
      });
      assert.ok(vscode.workspace.updateWorkspaceFolders(2, 0, { uri: vscode.Uri.file(inner), name: 'inner' }));
      await added;
      // The inner folder's own settings file is read when the folder joins; wait for it.
      for (let i = 0; i < 100; i++) {
        const value = vscode.workspace
          .getConfiguration('devSwitcher', vscode.Uri.file(inner))
          .inspect<string[]>('scan.exclude')?.workspaceFolderValue;
        if (value?.includes('inner-rule')) {
          return;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.fail('the inner folder settings never loaded');
    });

    after(async function () {
      this.timeout(30000);
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length > 2) {
        const removed = new Promise<void>((resolve) => {
          const sub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
            sub.dispose();
            resolve();
          });
        });
        vscode.workspace.updateWorkspaceFolders(2, folders.length - 2);
        await removed;
      }
      if (workspaceFile && workspaceText !== undefined) {
        writeFileSync(workspaceFile, workspaceText); // updateWorkspaceFolders rewrote it
      }
      if (nest) {
        // Just removed from the workspace, the folder can stay locked by its watcher a moment.
        rmSync(nest, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      }
    });

    it('lists the inner folder’s files once, with the inner folder’s exclusions', async () => {
      const rels = (await workspaceScan().find('**/package.json')).map((uri) => uri.fsPath).sort();
      const inner = (p: string): string => join(nest, 'inner', ...p.split('/'));
      assert.equal(rels.filter((p) => p === inner('package.json')).length, 1, rels.join('\n'));
      assert.ok(!rels.includes(inner('inner-rule/package.json')), 'the inner folder excludes inner-rule/');
    });

    it('a capped search over owned folders returns what it is asked for', async () => {
      const hits = await workspaceScan().find('**/package.json', 2);
      assert.equal(hits.length, 2);
      assert.equal(new Set(hits.map((u) => u.toString())).size, 2);
    });
  });
});
