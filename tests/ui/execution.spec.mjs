import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './workbench.mjs';

test('Run Test in CodeLens generates the configured HTML report alongside live results and output', async ({ workbench }) => {
  const { page, runTest, workspace } = workbench;
  const report = path.join(workspace, 'playwright-report', 'index.html');
  expect(await fs.readdir(workspace)).not.toContain('playwright-report');
  await runTest('UI passing test');
  await expect(page.getByText('Last run passed · 1 passed · 0 failed · 0 flaky · 0 skipped', { exact: true })).toBeVisible();
  expect(await fs.readFile(report, 'utf8')).toContain('Playwright Test Report');
  await expect(page.locator('.terminal-wrapper')).toBeVisible();
  await expect(page.locator('.terminal-wrapper')).toContainText('Companion run passed: 1/1 passed');
  await expect(page.locator('.terminal-wrapper')).toContainText(/npx[' ]+playwright[' ]+test[' ]+--config[' ]+playwright\.config\.cjs/);
  await expect(page.locator('.terminal-wrapper')).not.toContainText(/Code Helper \(Plugin\)|cli\.js|companionReporter\.cjs/);
  await page.getByRole('treeitem', { name: /runner\.spec\.ts/ }).locator('.monaco-tl-twistie').click();
  const passed = page.getByRole('treeitem', { name: /UI passing test/ });
  await expect(passed).toContainText('Passed');
  await expect(passed.locator('.codicon-pass')).toBeVisible();
});

test('opens a report from actual read-only output after switching terminals', async ({ workbench, request }) => {
  const { page, runTest, command, modifier } = workbench;
  await runTest('UI report link');
  await expect(page.getByText('Last run passed · 1 passed · 0 failed · 0 flaky · 0 skipped', { exact: true })).toBeVisible();
  await command('Terminal: Create New Terminal');
  await command('Terminal: Focus Previous Terminal');
  await page.locator('.terminal-wrapper.active .xterm-screen').click({ position: { x: 600, y: 10 } });
  await expect(page.locator('.terminal-wrapper.active')).toContainText('Companion run passed: 1/1 passed');
  const line = page.locator('.terminal-wrapper.active .xterm-accessibility-tree [role="listitem"]')
    .filter({ hasText: 'npm exec -- playwright show-report "report with spaces"' });
  await expect(line).toBeVisible();
  await page.keyboard.down(modifier);
  let offset = 20;
  const hoverCommand = async () => {
    const screen = await page.locator('.terminal-wrapper.active .xterm-screen').boundingBox();
    const rows = page.locator('.terminal-wrapper.active .xterm-accessibility-tree [role="listitem"]');
    const row = await rows.evaluateAll(items => items.findIndex(item => item.textContent.includes('npm exec -- playwright show-report "report with spaces"')));
    offset = offset === 20 ? 25 : 20;
    // The accessibility overlay can be offset from the canvas on newer hosts.
    await page.mouse.move(screen.x + offset, screen.y + (row + 0.5) * screen.height / await rows.count());
    return page.locator('.terminal-wrapper.active .xterm-screen').getAttribute('class');
  };
  await expect.poll(hoverCommand).toMatch(/xterm-cursor-pointer/);
  await page.mouse.down();
  await expect.poll(hoverCommand).toMatch(/xterm-cursor-pointer/);
  await page.mouse.up();
  await page.keyboard.up(modifier);
  const reportOutput = page.locator('.terminal-wrapper.active');
  await expect(reportOutput).toContainText('Serving HTML report at');
  const terminalText = await reportOutput.innerText();
  const url = /http:\/\/localhost:\d+/.exec(terminalText)?.[0];
  expect(url).toBeTruthy();
  const response = await request.get(url);
  expect(await response.text()).toContain('UI report from the originating workspace');
});

test('shows discovery failures in Problems and clears them after repairing the editor', async ({ workbench }) => {
  const { page, file, source, openFile, command, replaceEditor, runTest, modifier } = workbench;
  await openFile(file);
  await replaceEditor("import 'ui-missing-module';\n" + source);
  await page.keyboard.press(`${modifier}+S`);
  await expect.poll(() => fs.readFile(file, 'utf8')).toContain('ui-missing-module');
  await command('View: Toggle Problems');
  await expect(page.locator('.markers-panel')).toContainText('ui-missing-module');
  await openFile(file);
  await replaceEditor(source);
  await page.keyboard.press(`${modifier}+S`);
  await expect(page.locator('.markers-panel')).not.toContainText('ui-missing-module');
  await runTest('UI passing test');
  await expect(page.getByText('Last run passed · 1 passed · 0 failed · 0 flaky · 0 skipped', { exact: true })).toBeVisible();
});

test('shows Stopped in CodeLens on cancellation and clears live step highlights', async ({ workbench }) => {
  const { page, runTest, openFile, command, workspace, file, source, replaceEditor, modifier } = workbench;
  const lenses = page.locator('.codelens-decoration:visible');
  const running = lenses.filter({ hasText: 'Running…' });
  const stopped = lenses.filter({ hasText: 'Stopped' });
  const waiting = () => page.locator('.view-lines span').evaluateAll(elements => elements.some(element =>
    element.ownerDocument.defaultView.getComputedStyle(element, '::after').content.includes('waiting')));
  await runTest('UI slow step');
  await expect.poll(waiting).toBe(true);
  await openFile(path.join(workspace, 'other.txt'));
  await expect.poll(waiting).toBe(false);
  await openFile(file);
  await expect.poll(waiting).toBe(true);
  await expect(running).toBeVisible();
  await command('Playwright: Cancel Running Companion Test');
  await expect(page.getByText(/Last run cancelled/)).toBeVisible();
  await expect.poll(waiting).toBe(false);
  await expect(stopped).toBeVisible();
  await expect(running).toHaveCount(0);
  await runTest('UI slow step');
  await expect.poll(waiting).toBe(true);
  await expect(running).toBeVisible();
  await expect(stopped).toHaveCount(0);
  await replaceEditor('// edited while running\n' + source);
  await expect.poll(waiting).toBe(false);
  await page.keyboard.press(`${modifier}+S`);
  await openFile(path.join(workspace, 'other.txt'));
  await openFile(file);
  await expect.poll(waiting).toBe(false);
  await command('Playwright: Cancel Running Companion Test');
  await expect(page.getByText(/Last run cancelled/)).toBeVisible();
  await expect.poll(waiting).toBe(false);
});

test('updates snapshots through the visible More actions menu for the selected test', async ({ workbench }) => {
  const { page, runTest, file, clickCodeLens } = workbench;
  await runTest('UI snapshot update');
  await expect(page.getByText(/Last run failed/)).toBeVisible();
  await clickCodeLens('UI snapshot update', 'More…', 'Failed (view failure)');
  await expect(page.locator('.quick-input-widget')).toBeVisible();
  await page.locator('.quick-input-widget input').fill('Update Snapshots');
  await page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Update Snapshots' }).click();
  await expect(page.getByText('Last run passed · 1 passed · 0 failed · 0 flaky · 0 skipped', { exact: true })).toBeVisible();
  expect(await fs.readFile(path.join(`${file}-snapshots`, `ui-${process.platform}.txt`), 'utf8')).toBe('new baseline');
});
