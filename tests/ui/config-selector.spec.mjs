import fs from 'node:fs/promises';
import path from 'node:path';
import { test, expect } from './workbench.mjs';

test('selects a config in Browse Tests and remembers it after reload', async ({ workbench }) => {
  const { page, workspace, command, panel } = workbench;
  let browse = await panel('browse');
  let selector = browse.getByLabel('Test Explorer Config');
  await expect(selector).toHaveValue(/playwright\.config\.cjs/);
  await expect(page.getByRole('treeitem', { name: 'workspace', exact: true })).toBeVisible();
  await expect(page.locator('.monaco-list-row').filter({ hasText: /^Config:/ })).toHaveCount(0);
  await fs.writeFile(path.join(workspace, 'playwright.other.config.cjs'),
    "module.exports = { testDir: '.', testMatch: 'other.spec.ts' };\n");
  await fs.writeFile(path.join(workspace, 'other.spec.ts'),
    "import { test } from '@playwright/test';\ntest('UI other config test', async () => {});\n");
  const settingsPath = path.join(workspace, '.vscode/settings.json');
  const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  settings['playwrightCodeLensRunner.configFiles'] = ['playwright.config.cjs', 'playwright.other.config.cjs'];
  await fs.writeFile(settingsPath, JSON.stringify(settings));
  await expect(selector.locator('option')).toHaveCount(3);
  await selector.selectOption({ label: 'All configs' });
  await expect(page.getByRole('treeitem', { name: /^playwright\.other\.config\.cjs/ })).toBeVisible();
  const other = await selector.locator('option').filter({ hasText: 'playwright.other.config.cjs' }).getAttribute('value');
  await selector.selectOption(other);
  await expect(page.getByRole('treeitem', { name: /^other\.spec\.ts/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /^runner\.spec\.ts/ })).toHaveCount(0);
  await browse.getByLabel('Search tests').fill('"other config"');
  await expect(page.getByRole('treeitem', { name: /UI other config test/ })).toBeVisible();
  await expect(browse.getByRole('status')).toHaveText('1 / 1 tests');
  await command('Developer: Reload Window');
  browse = await panel('browse');
  selector = browse.getByLabel('Test Explorer Config');
  await expect(selector).toHaveValue(other);
  await expect(browse.getByLabel('Search tests')).toHaveValue('');
  await expect(page.getByRole('treeitem', { name: /^other\.spec\.ts/ })).toBeVisible();
  await selector.selectOption({ label: 'All configs' });
  await expect(page.getByRole('treeitem', { name: /^playwright\.config\.cjs/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /^playwright\.other\.config\.cjs/ })).toBeVisible();
});
