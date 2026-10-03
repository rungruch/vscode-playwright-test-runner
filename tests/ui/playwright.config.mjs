import { defineConfig } from '../../fixtures/basic/node_modules/@playwright/test/index.mjs';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: '../../.vscode-test/ui-report', open: 'never' }]],
  outputDir: '../../.vscode-test/ui-results',
});
