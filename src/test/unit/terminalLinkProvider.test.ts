import * as assert from 'assert';
import {
  extractPlaywrightTerminalCommand,
  PLAYWRIGHT_TERMINAL_COMMAND_PATTERN,
  CompanionTerminalOutputFormatter,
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
      'npm exec -- playwright show-report "my reports"',
    ];

    const expected = [
      'npx playwright show-report',
      'pnpm exec playwright show-report /path/to/report',
      'npx playwright show-trace test-results/trace.zip',
      'yarn playwright test tests/example.spec.ts',
      'bunx playwright install --with-deps',
      'bun playwright test',
      'npm exec -- playwright show-report "my reports"',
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

  test('parses quoted paths and shell characters as literal CLI arguments', () => {
    assert.deepStrictEqual(extractPlaywrightTerminalCommand('npm exec -- playwright show-report "my reports"')?.args,
      ['show-report', 'my reports']);
    assert.deepStrictEqual(extractPlaywrightTerminalCommand('npx playwright show-trace "my traces/a.zip"')?.args,
      ['show-trace', 'my traces/a.zip']);
    assert.deepStrictEqual(extractPlaywrightTerminalCommand("yarn playwright show-report 'C:\\my reports\\report'")?.args,
      ['show-report', 'C:\\my reports\\report']);
    assert.deepStrictEqual(extractPlaywrightTerminalCommand('npx playwright show-trace "$(echo secret);a.zip"')?.args,
      ['show-trace', '$(echo secret);a.zip']);
    assert.strictEqual(extractPlaywrightTerminalCommand('npx playwright show-trace "unfinished'), undefined);
  });

  test('keeps managed suggestions clickable when output arrives across arbitrary chunk boundaries', () => {
    const source = '\u001b[32mTo open: npx playwright show-report "my reports"\n'
      + 'pnpm exec playwright show-trace "my traces/a.zip"\nyarn playwright install chromium\n'
      + 'npx playwright test one.spec.ts\nordinary output';
    const expected = source.replace('npx playwright show-report', 'npm exec -- playwright show-report')
      .replace('pnpm exec playwright show-trace', 'npm exec -- playwright show-trace')
      .replace('yarn playwright install', 'npm exec -- playwright install');
    for (let size = 1; size <= source.length; size++) {
      const formatter = new CompanionTerminalOutputFormatter();
      let actual = '';
      for (let offset = 0; offset < source.length; offset += size) { actual += formatter.push(source.slice(offset, offset + size)); }
      actual += formatter.push('', true);
      assert.strictEqual(actual, expected, `chunk size ${size}`);
    }
  });
});
