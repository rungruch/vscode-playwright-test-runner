import * as assert from 'assert';
import {
  buildInstallBrowsersCommand,
  buildInstallPlaywrightCommand,
  isMissingBrowserError,
} from '../../core/installCommands';

suite('installCommands', () => {
  test('builds browser install commands across package managers', () => {
    assert.strictEqual(
      buildInstallBrowsersCommand({
        packageManager: 'npm',
        browsers: ['chromium', 'firefox', 'webkit'],
      }),
      'npx playwright install chromium firefox webkit',
    );

    assert.strictEqual(
      buildInstallBrowsersCommand({
        packageManager: 'pnpm',
        browsers: ['chromium'],
        withDeps: true,
      }),
      'pnpm exec playwright install --with-deps chromium',
    );

    assert.strictEqual(
      buildInstallBrowsersCommand({
        packageManager: 'yarn',
        browsers: ['webkit'],
      }),
      'yarn playwright install webkit',
    );

    assert.strictEqual(
      buildInstallBrowsersCommand({
        packageManager: 'bun',
        browsers: ['firefox'],
        withDeps: true,
      }),
      'bunx playwright install --with-deps firefox',
    );

    assert.strictEqual(
      buildInstallBrowsersCommand({
        packageManager: 'npm',
        withDeps: true,
      }),
      'npx playwright install --with-deps',
    );
  });

  test('builds playwright init commands across package managers', () => {
    assert.strictEqual(
      buildInstallPlaywrightCommand({
        packageManager: 'npm',
        browsers: ['chromium', 'firefox'],
        lang: 'ts',
        gha: true,
        installDeps: true,
      }),
      'npm init playwright@latest --yes "--" . --browser=chromium --browser=firefox --gha --install-deps',
    );

    assert.strictEqual(
      buildInstallPlaywrightCommand({
        packageManager: 'pnpm',
        lang: 'js',
        browsers: ['chromium'],
      }),
      'pnpm create playwright --yes "--" . --browser=chromium --lang=js',
    );

    assert.strictEqual(
      buildInstallPlaywrightCommand({
        packageManager: 'bun',
      }),
      'bun create playwright --yes "--" .',
    );
  });

  test('detects missing browser error patterns accurately', () => {
    const errorOutput = [
      "Error: browserType.launch: Executable doesn't exist at /Users/runner/Library/Caches/ms-playwright/chromium-1155/chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      'Please run the following command to download new browsers: npx playwright install',
    ];

    for (const text of errorOutput) {
      assert.strictEqual(isMissingBrowserError(text), true, `Should detect missing browser in: ${text}`);
    }

    const normalOutput = [
      'Running 5 tests using 2 workers',
      '5 passed (2.3s)',
      'Error: expect(received).toBe(expected)',
    ];

    for (const text of normalOutput) {
      assert.strictEqual(isMissingBrowserError(text), false, `Should not detect missing browser in: ${text}`);
    }
  });
});
