import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { test as base, expect, _electron } from '../../fixtures/basic/node_modules/@playwright/test/index.mjs';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

export const test = base.extend({
  // Playwright requires a destructured fixture argument even when there are no dependencies.
  // eslint-disable-next-line no-empty-pattern
  workbench: async ({}, use, testInfo) => {
    if (!process.env.PLAYWRIGHT_UI_VSCODE_PATH) { throw new Error('Launch UI tests with npm run test:ui.'); }
    // Playwright resolves macOS's /var alias to /private/var in discovery reports.
    const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pw-ui-')));
    const workspace = path.join(temporary, 'workspace');
    const userData = path.join(temporary, 'profile');
    const marker = path.join(workspace, 'release-step.txt');
    const report = path.join(workspace, 'report with spaces');
    let app;
    let page;
    try {
      await fs.mkdir(path.join(workspace, '.vscode'), { recursive: true });
      await fs.mkdir(path.join(userData, 'User'), { recursive: true });
      await fs.mkdir(report);
      await fs.symlink(path.join(root, 'fixtures/basic/node_modules'), path.join(workspace, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir');
      await fs.writeFile(path.join(workspace, 'package.json'), JSON.stringify({ devDependencies: { '@playwright/test': '1.62.1' } }));
      await fs.writeFile(path.join(workspace, 'playwright.config.cjs'),
        `module.exports = { testDir: '.', testMatch: 'runner.spec.ts', workers: 1, reporter: [['list'], ['html', { open: 'never' }]], timeout: 60000 };\n`);
      await fs.writeFile(path.join(report, 'index.html'), '<html><body>UI report from the originating workspace</body></html>');
      const source = `import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';

test('UI passing test', async () => {
  expect(process.env.UI_SMOKE_MARKER).toBe('originating workspace');
});

test('UI report link', async () => {
  console.log('npx playwright show-report "report with spaces"');
  expect(true).toBe(true);
});

test('UI snapshot update', async () => {
  expect('new baseline').toMatchSnapshot('ui.txt');
});

test('UI slow step', async () => {
  await test.step('UI waiting step', async () => {
    await expect.poll(() => existsSync(${JSON.stringify(marker)}), { timeout: 60000 }).toBe(true);
  });
});
`;
      const file = path.join(workspace, 'runner.spec.ts');
      await fs.writeFile(file, source);
      await fs.mkdir(`${file}-snapshots`);
      await fs.writeFile(path.join(`${file}-snapshots`, `ui-${process.platform}.txt`), 'previous baseline');
      await fs.writeFile(path.join(workspace, 'other.txt'), 'Another editor tab\n');
      const settings = {
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'window.restoreWindows': 'none',
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'extensions.autoCheckUpdates': false,
        'editor.accessibilitySupport': 'on',
        'editor.minimap.enabled': false,
        'editor.autoIndent': 'none',
        'editor.multiCursorModifier': 'alt',
        'typescript.validate.enable': false,
        'terminal.integrated.enablePersistentSessions': false,
        // Keep link hover overlays from intercepting the automated canvas click.
        'terminal.integrated.showLinkHover': false,
        'playwrightCodeLensRunner.configFiles': ['playwright.config.cjs'],
        'playwrightCodeLensRunner.codeLens.layout': 'compact',
        'playwrightCodeLensRunner.executionDecorations.enabled': true,
        'playwrightCodeLensRunner.environment': { UI_SMOKE_MARKER: 'originating workspace', CLAUDECODE: '1' },
      };
      await fs.writeFile(path.join(userData, 'User/settings.json'), JSON.stringify(settings));
      await fs.writeFile(path.join(workspace, '.vscode/settings.json'), JSON.stringify(Object.fromEntries(
        Object.entries(settings).filter(([key]) => key.startsWith('playwrightCodeLensRunner.')),
      )));
      const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined
        && key !== 'ELECTRON_RUN_AS_NODE' && key !== 'NO_COLOR'));
      app = await _electron.launch({ executablePath: process.env.PLAYWRIGHT_UI_VSCODE_PATH,
        args: ['--user-data-dir', userData, '--extensions-dir', process.env.PLAYWRIGHT_UI_EXTENSIONS,
          `--extensionDevelopmentPath=${root}`, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
          '--disable-updates', '--no-sandbox', '--disable-gpu-sandbox', workspace], env, timeout: 30_000 });
      page = await app.firstWindow();
      await page.locator('.monaco-workbench').waitFor();
      await app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
      await page.getByRole('tab', { name: 'Playwright', exact: true }).click();
      await expect(page.getByRole('treeitem', { name: /^runner\.spec\.ts/ })).toBeVisible();
      const command = async title => {
        await page.keyboard.press(`${modifier}+Shift+P`);
        const input = page.locator('.quick-input-widget input');
        await expect(input).toBeVisible();
        await input.fill(`>${title}`);
        const option = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: title }).first();
        await expect(option).toBeVisible();
        await option.click();
      };
      const openFile = async target => {
        await page.keyboard.press(`${modifier}+P`);
        const input = page.locator('.quick-input-widget input');
        await expect(input).toBeVisible();
        await input.fill(target);
        const option = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: path.basename(target) }).first();
        await expect(option).toBeVisible();
        await option.click();
        await expect(page.locator('.tabs-container .tab').filter({ hasText: path.basename(target) })).toBeVisible();
        await expect(page.locator('.quick-input-widget')).toBeHidden();
      };
      const replaceEditor = async text => {
        // Monaco keeps overscan lines in the DOM above and below the clipped viewport.
        const viewport = await page.locator('.monaco-editor .overflow-guard').boundingBox();
        const lines = await page.locator('.view-lines .view-line').all();
        const bounds = await Promise.all(lines.map(line => line.boundingBox()));
        const index = bounds.findIndex(box => box && viewport && box.y >= viewport.y
          && box.y + box.height <= viewport.y + viewport.height);
        expect(index).toBeGreaterThanOrEqual(0);
        await lines[index].click({ position: { x: 10, y: bounds[index].height / 2 } });
        await page.keyboard.press(`${modifier}+A`);
        await page.keyboard.insertText(text);
      };
      const lens = title => page.locator('.codelens-decoration:visible').filter({ hasText: title });
      const clickCodeLens = async (title, action, status) => {
        await openFile(file);
        const line = source.split('\n').findIndex(value => value.includes(`test('${title}'`)) + 1;
        await page.keyboard.press('Control+G');
        const input = page.locator('.quick-input-widget input');
        await expect(input).toBeVisible();
        await input.fill(`:${line}`);
        const destination = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: `line ${line}` }).first();
        await expect(destination).toBeVisible();
        await destination.click();
        await expect(page.locator('.quick-input-widget')).toBeHidden();
        // Go to Line positions the declaration; its CodeLens row is the closest row above it.
        const rows = lens(action);
        await expect(rows.first()).toBeVisible();
        if (status) { await expect(rows.filter({ hasText: status })).toBeVisible(); }
        const candidates = await rows.all();
        const editorLine = page.locator('.view-lines .view-line').filter({ hasText: `test('${title}'` });
        await expect(editorLine).toBeVisible();
        const declaration = await editorLine.boundingBox();
        const bounds = await Promise.all(candidates.map(candidate => candidate.boundingBox()));
        const index = bounds.reduce((chosen, box, i) => box && declaration && box.y < declaration.y
          && (!bounds[chosen] || box.y > bounds[chosen].y) ? i : chosen, 0);
        // A visible-row index can change as Monaco virtualizes offscreen CodeLens widgets.
        const widgetId = await candidates[index].getAttribute('widgetid');
        // Monaco renders plain text while resolving commands; only anchors can execute them.
        await page.locator(`.codelens-decoration[widgetid="${widgetId}"]`).locator('a').filter({ hasText: action }).click();
      };
      const runTest = title => clickCodeLens(title, 'Run Test');
      const panel = async name => {
        let found;
        await expect.poll(async () => {
          for (const frame of page.frames()) {
            if (await frame.locator(`body[data-panel="${name}"]`).count().catch(() => 0)) { found = frame; return true; }
          }
          return false;
        }, { message: `${name} controls webview is ready` }).toBe(true);
        return found;
      };
      await use({ app, page, workspace, file, source, marker, command, openFile, runTest, clickCodeLens, replaceEditor, modifier, panel });
    } finally {
      if (page && testInfo.status !== testInfo.expectedStatus) {
        await page.screenshot({ path: testInfo.outputPath('workbench.png') }).catch(() => undefined);
        await fs.writeFile(testInfo.outputPath('workbench.txt'), await page.locator('body').innerText().catch(() => 'Window closed'));
        await fs.cp(path.join(userData, 'logs'), testInfo.outputPath('logs'), { recursive: true }).catch(() => undefined);
        await app.context().tracing.stop({ path: testInfo.outputPath('trace.zip') }).catch(() => undefined);
      } else if (app) {
        await app.context().tracing.stop().catch(() => undefined);
      }
      if (app) { await app.close().catch(() => undefined); }
      await fs.rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
});

export { expect };
