import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as path from 'path';
import { parseDiscoveryOutput } from '../../core/discoveryParser';
import { runDiscoveryCommand } from '../../discoveryCommand';

const cli = { executable: process.execPath, argsPrefix: ['-e'], source: 'explicit' as const };
const cwd = process.cwd();
const base = { id: 'config', cwd };

suite('discovery command', () => {
  test('isolates concurrent reporter files, prefers them over stdout and cleans up on nonzero exit', async () => {
    const env = { PLAYWRIGHT_JSON_OUTPUT_FILE: 'ignored', PLAYWRIGHT_JSON_OUTPUT_NAME: 'ignored' };
    const runs = await Promise.all([0, 1].map(exit => runDiscoveryCommand(cli, [`
      const file = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME;
      if (file !== process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || !require('path').isAbsolute(file)) throw Error('invalid output path');
      process.stderr.write(file);
      console.log(JSON.stringify({ config: { rootDir: 'wrong' } }));
      require('fs').writeFileSync(file, JSON.stringify({ config: { rootDir: 'tests-${exit}' }, suites: [] }));
      console.log('after reporter');
      process.exitCode = ${exit};
    `], { cwd, env })));
    assert.notStrictEqual(runs[0].stderr, runs[1].stderr);
    for (const [exit, run] of runs.entries()) {
      assert.strictEqual(run.result.exitCode, exit);
      assert.strictEqual(run.source, 'file');
      assert.strictEqual(parseDiscoveryOutput(run.report, base, run.source).rootDir, path.join(cwd, `tests-${exit}`));
      await assert.rejects(fs.stat(path.dirname(run.stderr)), { code: 'ENOENT' });
    }
    assert.strictEqual(env.PLAYWRIGHT_JSON_OUTPUT_FILE, 'ignored');
  });

  test('falls back to noisy stdout only if the CLI did not create a report', async () => {
    const script = `console.log('before', JSON.stringify({suites: []}), 'after');`;
    const legacy = await runDiscoveryCommand(cli, [script], { cwd, env: {} });
    assert.strictEqual(legacy.source, 'stdout');
    assert.deepStrictEqual(parseDiscoveryOutput(legacy.report, base, legacy.source).errors, []);
    const broken = await runDiscoveryCommand(cli, [
      script + "require('fs').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, '{');",
    ], { cwd, env: {} });
    assert.strictEqual(broken.source, 'file');
    assert.deepStrictEqual(parseDiscoveryOutput(broken.report, base, broken.source).errors,
      ['Playwright did not produce a JSON report.']);
  });
});
