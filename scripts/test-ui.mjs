#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { downloadAndUnzipVSCode, runVSCodeCommand } from '@vscode/test-electron';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const playwrightCli = path.join(root, 'fixtures/basic/node_modules/@playwright/test/cli.js');
try {
  await fs.access(playwrightCli);
} catch {
  throw new Error('UI tests use the pinned Playwright fixture. Run npm run test:fixture first.');
}

const executable = await downloadAndUnzipVSCode({ version: process.env.PLAYWRIGHT_UI_VSCODE_VERSION ?? '1.125.1' });
const extensions = path.join(root, '.vscode-test/extensions');
if (!(await fs.stat(path.join(extensions, 'ms-playwright.playwright-1.1.19')).catch(() => undefined))) {
  await runVSCodeCommand(['--extensions-dir', extensions, '--install-extension', 'ms-playwright.playwright@1.1.19',
    '--do-not-include-pack-dependencies'], { vscodeExecutablePath: executable });
}

const child = spawn(process.execPath, [playwrightCli, 'test', '--config', 'tests/ui/playwright.config.mjs', ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_UI_VSCODE_PATH: executable, PLAYWRIGHT_UI_EXTENSIONS: extensions },
});
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
