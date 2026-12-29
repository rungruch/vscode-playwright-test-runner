import * as assert from 'assert';
import { buildCompanionTestArguments, buildFlakeLabArguments } from '../../core/runArguments';
import { customRunControl, validateWorkers } from '../../core/runControls';
import { sidebarMessage } from '../../core/sidebarMessages';
import { supportsSnapshotUpdateModes, supportsUpdateSourceMethod } from '../../core/version';

suite('sidebar run controls', () => {
  test('accepts Config, positive integers, and positive integer percentages only', () => {
    for (const [value, expected] of [['config', 'config'], [2, '2'], [' 50% ', '50%'], ['150%', '150%']] as const) {
      assert.strictEqual(validateWorkers(value), expected);
    }
    for (const value of [0, -1, 1.5, '', '0%', '2.5%', '02', 'auto', '2;echo', Infinity, 1e20, {}, true]) {
      assert.strictEqual(validateWorkers(value), undefined, String(value));
    }
  });

  test('defaults add no flags, overrides add each controlled flag exactly once', () => {
    const selection = { files: [], titleFilters: [] };
    assert.deepStrictEqual(buildCompanionTestArguments(selection, { cwd: '/ws', headed: false, workers: 'config',
      updateSnapshots: 'config', updateSourceMethod: 'config' }), ['test']);
    assert.deepStrictEqual(buildCompanionTestArguments(selection, { cwd: '/ws', headed: true, workers: '50%',
      trace: 'retain-on-failure', updateSnapshots: 'changed', updateSourceMethod: '3way' }),
    ['test', '--headed', '--workers', '50%', '--trace', 'retain-on-failure', '--update-source-method', '3way', '--update-snapshots=changed']);
    const extraOptions = ['--headed', '-j2', '--trace=off', '-u', '--update-source-method=patch'];
    assert.deepStrictEqual(buildCompanionTestArguments(selection, { cwd: '/ws', headed: true, workers: 3,
      trace: 'retain-on-failure', updateSnapshots: 'all', updateSourceMethod: 'overwrite', extraOptions }), ['test']);
    assert.ok(customRunControl(['--workers', '4'], 'workers'));
    assert.ok(customRunControl(['-uall'], 'updateSnapshots'));
    assert.ok(customRunControl(['--debug'], 'workers'));
    assert.ok(customRunControl(['--debug'], 'headed'));
    assert.ok(!customRunControl(['--headedness', '--workers-other=4'], 'workers'));
  });

  test('gates explicit snapshot and source update choices at 1.50, including unknown versions', () => {
    for (const version of ['', 'Version 1.38.0', '1.49.9']) {
      assert.ok(!supportsSnapshotUpdateModes(version));
      assert.ok(!supportsUpdateSourceMethod(version));
    }
    for (const version of ['Version 1.50.0', '1.62.1']) {
      assert.ok(supportsSnapshotUpdateModes(version));
      assert.ok(supportsUpdateSourceMethod(version));
    }
  });

  test('retains independent Flake Lab defaults while honoring custom worker and trace flags', () => {
    const args = buildFlakeLabArguments({ files: [], titleFilters: [] }, { cwd: '/ws', repeatEach: 3,
      workers: 1, retries: 1, trace: 'on', failOnFlakyTests: false, extraOptions: ['--workers=2', '--trace=off'] });
    assert.deepStrictEqual(args, ['test', '--repeat-each', '3', '--retries', '1', '--workers=2', '--trace=off']);
  });

  test('allowlists messages and setting keys, discarding arbitrary commands and objects', () => {
    assert.deepStrictEqual(sidebarMessage({ type: 'setting', key: 'companion.workers', value: '50%' }),
      { type: 'setting', key: 'companion.workers', value: '50%' });
    for (const value of [null, 'ready', { type: 'executeCommand', command: 'evil' },
      { type: 'action', action: 'clearCache' }, { type: 'setting', key: 'runOptions', value: '--debug' },
      { type: 'setting', key: 'companion.workers', value: {} }, { type: 'search', query: 'x'.repeat(4097) }]) {
      assert.strictEqual(sidebarMessage(value), undefined);
    }
  });
});
