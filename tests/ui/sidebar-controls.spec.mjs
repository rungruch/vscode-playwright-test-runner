import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './workbench.mjs';

test('orders the panels and searches with keyboard access while preserving visible results', async ({ workbench }, testInfo) => {
  const { page, panel, runTest } = workbench;
  const browse = await panel('browse');
  const positions = [];
  for (const name of ['Browse Tests', 'Test Explorer', 'Run Settings', 'Playwright Artifacts']) {
    const header = page.locator('.pane-header').filter({ hasText: new RegExp(`^${name}$`) });
    await expect(header).toBeVisible();
    positions.push((await header.boundingBox()).y);
  }
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  const select = browse.getByLabel('Test Explorer Config');
  await select.focus();
  await select.press('Tab');
  const search = browse.getByLabel('Search tests');
  await expect(search).toBeFocused();
  await page.getByRole('treeitem', { name: 'workspace', exact: true }).locator('.monaco-tl-twistie').click();
  await expect(page.getByRole('treeitem', { name: /^runner\.spec\.ts/ })).toBeHidden();
  await search.fill('"UI passing" !snapshot');
  await expect(browse.getByRole('status')).toHaveText('1 / 4 tests');
  await expect(page.getByRole('treeitem', { name: /UI passing test/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /UI snapshot update/ })).toHaveCount(0);
  await runTest('UI passing test');
  await expect(page.getByRole('treeitem', { name: /UI passing test.*Passed/ })).toBeVisible();
  await search.fill('nothing-matches');
  await expect(browse.getByRole('status')).toHaveText('0 / 4 tests');
  await expect(page.getByRole('treeitem', { name: /No matching tests/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Run History & Sessions/ })).toBeVisible();
  await search.fill('');
  await expect(browse.getByRole('status')).toHaveText('4 / 4 tests');
  await expect(page.getByRole('treeitem', { name: 'workspace', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await page.screenshot({ path: testInfo.outputPath('sidebar-controls.png') });
});

test('validates workers, persists folder settings, and reflects custom CLI overrides', async ({ workbench }) => {
  const { panel, workspace, command } = workbench;
  let settings = await panel('settings');
  const workers = settings.getByLabel('Workers', { exact: true });
  await workers.fill('0%');
  await workers.press('Enter');
  await expect(workers).toHaveAttribute('aria-invalid', 'true');
  await expect(settings.getByText('Use config, a positive integer, or a percentage such as 50%.')).toBeVisible();
  const browse = await panel('browse');
  await browse.getByLabel('Search tests').fill('passing');
  await expect(browse.getByRole('status')).toHaveText('1 / 4 tests');
  await expect(workers).toHaveValue('0%');
  await workers.fill('50%');
  await workers.press('Enter');
  const settingsPath = path.join(workspace, '.vscode/settings.json');
  const readSettings = async () => JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  await expect.poll(async () => (await readSettings())['playwrightCodeLensRunner.companion.workers']).toBe('50%');
  await settings.getByLabel('Show browser').check();
  await expect.poll(async () => (await readSettings())['playwrightCodeLensRunner.companion.headed']).toBe(true);
  await settings.getByText('Advanced', { exact: true }).click();
  await settings.getByLabel('Update method').selectOption('patch');
  await expect.poll(async () => (await readSettings())['playwrightCodeLensRunner.updateSourceMethod']).toBe('patch');
  const external = await readSettings();
  external['playwrightCodeLensRunner.companion.workers'] = 3;
  external['playwrightCodeLensRunner.runOptions'] = ['--headed', '--workers=2'];
  await fs.writeFile(settingsPath, JSON.stringify(external));
  await expect(workers).toHaveValue('3');
  await expect(workers).toBeDisabled();
  await expect(settings.getByLabel('Show browser')).toBeDisabled();
  await expect(settings.getByRole('button', { name: 'Open Settings', exact: true })).toBeVisible();
  await command('Developer: Reload Window');
  settings = await panel('settings');
  await expect(settings.getByLabel('Workers', { exact: true })).toHaveValue('3');
  await expect(settings.getByLabel('Show browser')).toBeChecked();
});

test('opens one failed attachment with the originating CLI rather than a newer unrelated trace', async ({ workbench }) => {
  const { page, panel, workspace, file, openFile, command } = workbench;
  const launchRecord = path.join(workspace, 'trace-launch.json');
  const wrapper = path.join(workspace, 'cli-wrapper.cjs');
  await fs.writeFile(wrapper, `const fs = require('node:fs');
if (process.argv[2] === 'show-trace') {
  const record = { args: process.argv.slice(2), cwd: process.cwd(), marker: process.env.UI_SMOKE_MARKER };
  const records = fs.existsSync(${JSON.stringify(launchRecord)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(launchRecord)}, 'utf8')) : [];
  fs.writeFileSync(${JSON.stringify(launchRecord)}, JSON.stringify([...records, record]));
} else { require(${JSON.stringify(path.join(workspace, 'node_modules/@playwright/test/cli.js'))}); }
`);
  await fs.writeFile(file, `import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
test('UI flaky attachment', async ({}, info) => {
  const trace = info.outputPath('recorded-flaky.zip'); writeFileSync(trace, 'CLI routing fixture');
  await info.attach('trace', { path: trace, contentType: 'application/zip' });
  expect(info.retry).toBe(1);
});
test('UI failed attachment', async ({}, info) => {
  const trace = info.outputPath('recorded-failed.zip'); writeFileSync(trace, 'CLI routing fixture');
  await info.attach('trace', { path: trace, contentType: 'application/zip' });
  expect(true).toBe(false);
});
`);
  await fs.writeFile(path.join(workspace, 'playwright.config.cjs'),
    "module.exports = { testDir: '.', testMatch: 'runner.spec.ts', workers: 1, retries: 1 };\n");
  await fs.mkdir(path.join(workspace, 'test-results'), { recursive: true });
  const unrelated = path.join(workspace, 'test-results/unrelated-trace.zip');
  await fs.writeFile(unrelated, 'A globally discovered trace must not be opened');
  await fs.utimes(unrelated, new Date('2030-01-01'), new Date('2030-01-01'));
  const settingsPath = path.join(workspace, '.vscode/settings.json');
  const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  settings['playwrightCodeLensRunner.cli.executable'] = process.execPath;
  settings['playwrightCodeLensRunner.cli.arguments'] = [wrapper];
  await fs.writeFile(settingsPath, JSON.stringify(settings));
  const controls = await panel('settings');
  await controls.getByLabel('Open trace after failure').check();
  await expect.poll(async () => JSON.parse(await fs.readFile(settingsPath, 'utf8'))['playwrightCodeLensRunner.companion.openTraceOnFailure']).toBe(true);
  await openFile(file);
  await command('Playwright: Run All Tests in File');
  await expect.poll(async () => JSON.parse(await fs.readFile(launchRecord, 'utf8').catch(() => '[]')).length).toBe(1);
  const [record] = JSON.parse(await fs.readFile(launchRecord, 'utf8'));
  expect(record.args[0]).toBe('show-trace');
  expect(record.args[1]).toMatch(/runner-UI-failed-attachment(?:-retry\d+)?[/\\]attachments[/\\]trace-.*\.zip$/);
  expect(record.args[1]).not.toBe(unrelated);
  expect(record.cwd).toBe(workspace);
  expect(record.marker).toBe('originating workspace');
  await expect(page.getByRole('treeitem', { name: /runner\.spec\.ts.*Failed/ })).toBeVisible();
});

test('renders a narrow sidebar in light, dark, and high contrast themes', async ({ workbench }, testInfo) => {
  const { page, workspace, panel } = workbench;
  const settingsPath = path.join(workspace, '.vscode/settings.json');
  const sidebar = page.locator('.part.sidebar');
  const box = await sidebar.boundingBox();
  await page.mouse.move(box.x + box.width, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 240, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const browse = await panel('browse');
  const controls = await panel('settings');
  await controls.getByText('Advanced', { exact: true }).click();
  await controls.getByText('Flake Lab', { exact: true }).click();
  await controls.getByText('Maintenance', { exact: true }).click();
  await controls.getByLabel('Workers', { exact: true }).scrollIntoViewIfNeeded();
  for (const [theme, css, name] of [['Default Light Modern', 'vs', 'light'], ['Default Dark Modern', 'vs-dark', 'dark'], ['Default High Contrast', 'hc-black', 'contrast']]) {
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    settings['workbench.colorTheme'] = theme;
    await fs.writeFile(settingsPath, JSON.stringify(settings));
    await expect(page.locator('.monaco-workbench')).toHaveClass(new RegExp(`(?:^| )${css}(?: |$)`));
    await expect(browse.getByLabel('Test Explorer Config')).toBeVisible();
    await expect(browse.getByLabel('Search tests')).toBeVisible();
    await expect(controls.getByLabel('Workers', { exact: true })).toBeVisible();
    expect(await browse.locator('body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    expect(await controls.locator('body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true);
    await sidebar.screenshot({ path: testInfo.outputPath(`narrow-${name}.png`) });
    await controls.getByRole('button', { name: 'Discovery Details', exact: true }).scrollIntoViewIfNeeded();
    await sidebar.screenshot({ path: testInfo.outputPath(`narrow-${name}-maintenance.png`) });
    await controls.getByLabel('Workers', { exact: true }).scrollIntoViewIfNeeded();
  }
});
