import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as vscode from 'vscode';
import { vsAdapter } from '../../adapters/vs/vsAdapter';
import { AdapterRegistry } from '../../core/adapterRegistry';
import { GroupOrchestrator } from '../../core/groupOrchestrator';
import { StateStore } from '../../core/stateStore';
import { TaskRunner } from '../../core/taskRunner';
import { getSettingsHtml } from '../../ui/settingsPanel/html';
import { SettingsPanel } from '../../ui/settingsPanel/settingsPanel';

class MemoryMemento implements vscode.Memento {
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

/** Chrome for a headless page run — no window, no focus taken (see settingsWebviewTyping). */
function findBrowser(): string | undefined {
  const candidates = [
    join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((p) => existsSync(p));
}

/** Open the Invocation tab, read the MSBuild properties field, type two lines and leave it. */
const SCENARIO = String.raw`
const tick = () => new Promise((r) => setTimeout(r, 20));
(async () => {
  const out = {};
  try {
    window.postMessage(Object.assign({ type: 'state' }, window.__state), '*');
    await tick();
    document.querySelector('[data-tab="invocation"]').click();
    await tick();
    // textContent: the headings are styled capitalized; compare the category ids themselves.
    out.headings = [...document.querySelectorAll('h3.cat')].map((h) => h.textContent);
    const field = document.querySelector('[data-option-id="msbuildProperties"]');
    out.tag = field ? field.tagName : null;
    out.label = field ? field.closest('.opt').querySelector('.opt-label').textContent : null;
    out.underCompiler = field ? field.closest('.opt').previousElementSibling.textContent : null;
    field.focus();
    field.value = 'PreferredToolArchitecture=x64\n\n/p:Flavor=3';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    field.blur();
    await tick();
    out.posts = window.__posts.filter((m) => m.type === 'setOption' || m.type === 'clearOption');
  } catch (e) {
    out.error = String(e && e.stack || e);
  }
  const pre = document.createElement('pre');
  pre.id = 'result';
  pre.textContent = JSON.stringify(out);
  document.body.appendChild(pre);
})();
`;

/**
 * ADR-026 / TASK-077 — the VS settings page offers "MSBuild properties" under the compiler
 * category and sends what is typed as one entry per line. The real panel builds the state,
 * with the VS adapter's real catalog and categories in it (the page renders whatever the
 * adapter declares), and the real webview document runs in a headless browser.
 */
describe('VS settings page: MSBuild properties field (ADR-026, TASK-077)', function () {
  this.timeout(120000);
  let dir: string;
  let browser: string;
  let state: Record<string, unknown>;

  before(async function () {
    const found = findBrowser();
    if (!found) {
      this.skip();
    }
    browser = found!;
    dir = mkdtempSync(join(tmpdir(), 'ds-vs-settings-'));
    const registry = new AdapterRegistry();
    const projects = await registry.scan();
    const store = new StateStore(new MemoryMemento());
    await store.setActiveProject(projects[0].id);
    const panel = new SettingsPanel(registry, store, new GroupOrchestrator(registry, store, new TaskRunner()), () => {});
    const built = await (panel as unknown as { buildState(quick: boolean): Promise<Record<string, unknown>> }).buildState(false);
    state = { ...built, optionCatalog: vsAdapter.optionCatalog, configCategories: vsAdapter.configCategories, invocation: {} };
  });

  after(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders the field under compiler and posts the typed lines', () => {
    const nonce = 'n0nce';
    const page = getSettingsHtml({ cspSource: "'self'" } as vscode.Webview, nonce);
    const harness =
      `<script nonce="${nonce}">window.__posts = []; window.__state = ${JSON.stringify(state)};` +
      `window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__posts.push(m), getState: () => undefined, setState: () => {} });</script>`;
    const html = page
      .replace('<script nonce="' + nonce + '">', harness + '<script nonce="' + nonce + '">')
      .replace('</body>', `<script nonce="${nonce}">${SCENARIO}</script></body>`);
    const file = join(dir, 'page.html');
    writeFileSync(file, html);
    const dom = execFileSync(
      browser,
      ['--headless=new', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(file).href],
      { encoding: 'utf8', timeout: 60000 },
    );
    const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(match, `the scenario reported back; page ends: ${dom.slice(-600)}`);
    const out = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));

    assert.equal(out.error, undefined, out.error);
    assert.deepEqual(out.headings.slice(0, 2), ['compiler', 'env']);
    assert.equal(out.tag, 'TEXTAREA');
    assert.equal(out.label, 'MSBuild properties');
    assert.equal(out.underCompiler, 'compiler');
    // One entry per line, blanks dropped; the pasted /p: is stripped later, at injection.
    assert.deepEqual(out.posts, [
      { type: 'setOption', optionId: 'msbuildProperties', value: ['PreferredToolArchitecture=x64', '/p:Flavor=3'] },
    ]);
  });
});
