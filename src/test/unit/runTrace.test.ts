import * as assert from 'assert';
import * as path from 'path';
import { parseCompanionJsonReport, withParsedReport } from '../../core/companionReport';
import { combineRunBatches } from '../../core/companionBatches';
import { CompanionRunSummary } from '../../core/companionTypes';
import { completedRunTrace } from '../../core/runTrace';

suite('recorded run traces', () => {
  const cwd = path.resolve('/workspace');
  const base: CompanionRunSummary = { id: 'run', kind: 'companion-run', targetId: 'target', cwd,
    status: 'failed', startedAt: 1, durationMs: 0, total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0,
    failures: [], args: ['test'], selection: { files: [], titleFilters: [] }, projects: [] };

  test('merges retry, project, repetition, and live attachment paths and retains batch metadata', () => {
    const liveTrace = path.resolve('/live.zip');
    const absoluteTrace = path.resolve('/absolute/project.zip');
    const result = (file: string, status = 'failed') => ({ status, attachments: [{ name: 'trace', path: file },
      { name: 'screenshot', path: 'ignore.png' }, { name: 'trace', body: 'not-a-file' }] });
    const parsed = parseCompanionJsonReport(JSON.stringify({ config: { rootDir: '/workspace/tests' }, suites: [{ file: 'a.spec.ts',
      specs: [{ title: 'test', line: 2, tests: [
        { projectName: 'chromium', results: [result('retry.zip'), result('recovered.zip', 'passed')] },
        { projectName: 'firefox', results: [result(absoluteTrace)] },
        { projectName: 'chromium', results: [result('repeat.zip'), result('retry.zip')] },
      ] }],
    }] }));
    const run = withParsedReport({ ...base, tests: [{ id: 'live', title: 'test', titlePath: ['test'],
      file: '/workspace/tests/a.spec.ts', line: 2, status: 'failed', tracePaths: [liveTrace] }] }, parsed);
    assert.strictEqual(run.tests?.length, 1);
    assert.strictEqual(run.tests?.[0].id, 'live');
    assert.deepStrictEqual(run.tests?.[0].tracePaths, [
      liveTrace, path.join(cwd, 'retry.zip'), path.join(cwd, 'recovered.zip'), absoluteTrace, path.join(cwd, 'repeat.zip'),
    ]);
    const combined = combineRunBatches(base, [run], { ...base, tests: [{ id: 'second', title: 'second', status: 'failed', tracePaths: ['/second.zip'] }] }, []);
    assert.deepStrictEqual(combined.tests?.flatMap((test) => test.tracePaths ?? []), [...run.tests![0].tracePaths!, '/second.zip']);
  });

  test('prefers an existing failed attachment, then flaky, and never scans for other traces', async () => {
    const run = { ...base, tests: [
      { id: 'flaky', title: 'flaky', status: 'flaky' as const, tracePaths: ['/flaky.zip'] },
      { id: 'passed', title: 'passed', status: 'passed' as const, tracePaths: ['/passed.zip'] },
      { id: 'failed', title: 'failed', status: 'failed' as const, tracePaths: ['/missing.zip', '/failed.zip'] },
    ] };
    const checked: string[] = [];
    assert.strictEqual(await completedRunTrace(run, async (file) => { checked.push(file); return file !== '/missing.zip'; }), '/failed.zip');
    assert.deepStrictEqual(checked, ['/missing.zip', '/failed.zip']);
    assert.strictEqual(await completedRunTrace(run, async (file) => file === '/flaky.zip'), '/flaky.zip');
    assert.strictEqual(await completedRunTrace(run, async () => false), undefined);
    for (const status of ['running', 'cancelled', 'incomplete'] as const) {
      assert.strictEqual(await completedRunTrace({ ...run, status }, async () => assert.fail('must not open')), undefined);
    }
  });
});
