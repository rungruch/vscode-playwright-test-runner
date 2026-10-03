import * as assert from 'assert';
import {
  extractPlaywrightTerminalCommand,
  PLAYWRIGHT_TERMINAL_COMMAND_PATTERN,
} from '../../core/terminalLink';

suite('terminalLinkProvider', () => {
  test('matches various Playwright CLI commands and extracts command correctly', () => {
    const lines = [
      'To open last HTML report run:  npx playwright show-report',
      '  pnpm exec playwright show-report /path/to/report  ',
      'npx playwright show-trace test-results/trace.zip',
      'yarn playwright test tests/example.spec.ts',
      'bunx playwright install --with-deps',
      'bun playwright test',
    ];

    const expected = [
      'npx playwright show-report',
      'pnpm exec playwright show-report /path/to/report',
      'npx playwright show-trace test-results/trace.zip',
      'yarn playwright test tests/example.spec.ts',
      'bunx playwright install --with-deps',
      'bun playwright test',
    ];

    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(PLAYWRIGHT_TERMINAL_COMMAND_PATTERN);
      assert.ok(match, `Expected to match line: "${lines[i]}"`);
      assert.strictEqual(match[1].trim(), expected[i]);

      const extracted = extractPlaywrightTerminalCommand(lines[i]);
      assert.ok(extracted, `Expected extracted command for: "${lines[i]}"`);
      assert.strictEqual(extracted.command, expected[i]);
    }
  });

  test('does not match unrelated terminal output', () => {
    const nonMatches = [
      'Running 5 tests using 1 worker',
      'npm run build',
      'git commit -m "playwright test"',
      'node server.js',
    ];

    for (const line of nonMatches) {
      const match = line.match(PLAYWRIGHT_TERMINAL_COMMAND_PATTERN);
      assert.strictEqual(match, null, `Expected no match for: "${line}"`);

      const extracted = extractPlaywrightTerminalCommand(line);
      assert.strictEqual(extracted, undefined);
    }
  });
});
