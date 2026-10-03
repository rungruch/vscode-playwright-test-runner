import * as assert from 'assert';
import { stripAnsi, stripBabelFrame } from '../../core/discoveryParser';

suite('diagnostics formatting', () => {
  test('stripAnsi removes terminal escape color sequences', () => {
    const raw = '\x1b[31mError:\x1b[0m \x1b[1mSomething failed\x1b[0m';
    assert.strictEqual(stripAnsi(raw), 'Error: Something failed');
  });

  test('stripBabelFrame removes babel pointer frames', () => {
    const errorWithFrame = [
      'SyntaxError: Unexpected token',
      '> 3 |   await page.goto("https://example.com");',
      '    |         ^',
      '    at Test.run (test.spec.ts:3:9)',
    ].join('\n');

    const stripped = stripBabelFrame(errorWithFrame);
    assert.ok(!stripped.includes('> 3 |'));
    assert.ok(stripped.includes('SyntaxError: Unexpected token'));
    assert.ok(stripped.includes('at Test.run (test.spec.ts:3:9)'));
  });
});
