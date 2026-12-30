import * as assert from 'assert';
import * as path from 'path';
import {
  isTitleMatch,
  lookupRetainedTestStatus,
  lookupTestRunStatus,
  parseCompanionJsonReport,
  withParsedReport,
} from '../../core/companionReport';
import { CompanionRunSummary } from '../../core/companionTypes';

suite('companionReport', () => {
  test('parses totals, failures, duration, and recovered flaky tests', () => {
    const parsed = parseCompanionJsonReport(JSON.stringify({
      suites: [{
        title: 'tests/example.spec.ts',
        file: '/ws/tests/example.spec.ts',
        specs: [
          { title: 'stable', line: 5, tests: [{ results: [{ status: 'passed', duration: 12 }] }] },
          {
            title: 'recovers',
            line: 9,
            tests: [{ results: [
              { status: 'failed', duration: 3, error: { message: 'first failure' } },
              { status: 'passed', duration: 7 },
            ] }],
          },
          {
            title: 'breaks',
            line: 14,
            tests: [{ results: [{ status: 'failed', duration: 8, error: { message: 'expected true' } }] }],
          },
          { title: 'skips', line: 18, tests: [{ results: [{ status: 'skipped', duration: 0 }] }] },
        ],
      }],
    }));
    assert.ok(parsed);
    assert.deepStrictEqual(
      { total: parsed.total, passed: parsed.passed, failed: parsed.failed, skipped: parsed.skipped, flaky: parsed.flaky, durationMs: parsed.durationMs },
      { total: 4, passed: 2, failed: 1, skipped: 1, flaky: 1, durationMs: 30 },
    );
    assert.strictEqual(parsed.failures[0].file, '/ws/tests/example.spec.ts');
    assert.strictEqual(parsed.failures[0].line, 14);
    assert.match(parsed.failures[0].message ?? '', /expected true/);
    assert.strictEqual(parsed.tests.length, 4);
    assert.deepStrictEqual(
      parsed.tests.map((t) => ({ title: t.title, status: t.status })),
      [
        { title: 'tests/example.spec.ts › stable', status: 'passed' },
        { title: 'tests/example.spec.ts › recovers', status: 'flaky' },
        { title: 'tests/example.spec.ts › breaks', status: 'failed' },
        { title: 'tests/example.spec.ts › skips', status: 'skipped' },
      ],
    );
  });

  test('parses top-level stats and global errors from Playwright JSON report', () => {
    const parsed = parseCompanionJsonReport(JSON.stringify({
      stats: {
        expected: 5,
        unexpected: 1,
        flaky: 2,
        skipped: 1,
        duration: 1250,
      },
      errors: [
        { message: 'Global teardown failed' },
      ],
      suites: [{
        title: 'suite.spec.ts',
        specs: [
          {
            title: 'direct flaky',
            tests: [{
              status: 'flaky',
              results: [
                { status: 'failed', duration: 10 },
                { status: 'passed', duration: 15 },
              ],
            }],
          },
        ],
      }],
    }));
    assert.ok(parsed);
    assert.strictEqual(parsed.flaky, 2);
    assert.strictEqual(parsed.durationMs, 1250);
    assert.strictEqual(parsed.failures.length, 1);
    assert.strictEqual(parsed.failures[0].message, 'Global teardown failed');
    assert.strictEqual(parsed.tests[0].status, 'flaky');
  });

  test('tolerates malformed or incomplete output', () => {
    assert.strictEqual(parseCompanionJsonReport('not json'), undefined);
    assert.deepStrictEqual(parseCompanionJsonReport('{"suites":[]}'), {
      total: 0,
      passed: 0,
      failed: 0,
      skipped: 0,
      flaky: 0,
      durationMs: 0,
      failures: [],
      tests: [],
    });
  });

  test('treats an expected failure as passed outcome', () => {
    const parsed = parseCompanionJsonReport(JSON.stringify({
      suites: [{
        title: 'tests/expected.spec.ts',
        file: '/ws/tests/expected.spec.ts',
        specs: [{
          title: 'known failure',
          line: 3,
          tests: [{ expectedStatus: 'failed', status: 'expected', results: [{ status: 'failed', duration: 4 }] }],
        }],
      }],
    }));

    assert.ok(parsed);
    assert.strictEqual(parsed.passed, 1);
    assert.strictEqual(parsed.failed, 0);
    assert.strictEqual(parsed.tests[0].status, 'passed');
  });
});

suite('lookupTestRunStatus', () => {
  const runningSummary: CompanionRunSummary = {
    id: 'run-1',
    kind: 'companion-run',
    targetId: 't1',
    cwd: '/ws',
    status: 'running',
    startedAt: 1000,
    durationMs: 100,
    total: 2,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    failures: [],
    args: [],
    selection: { files: [], titleFilters: [] },
    projects: [],
    currentTest: 'authentication › logs in',
    tests: [
      { id: '1', title: 'authentication › logs in', file: '/ws/tests/auth.spec.ts', line: 10, status: 'running' },
    ],
  };

  const finishedSummary: CompanionRunSummary = {
    id: 'run-2',
    kind: 'companion-run',
    targetId: 't1',
    cwd: '/ws',
    status: 'failed',
    startedAt: 1000,
    durationMs: 500,
    total: 2,
    passed: 1,
    failed: 1,
    skipped: 0,
    flaky: 0,
    failures: [
      { title: 'breaks', file: '/ws/tests/example.spec.ts', line: 25, message: 'assert error', titlePath: ['auth', 'breaks'] },
    ],
    args: [],
    selection: { files: [], titleFilters: [] },
    projects: [],
    tests: [
      { id: '1', title: 'auth › works', file: '/ws/tests/example.spec.ts', line: 15, status: 'passed', durationMs: 42 },
      { id: '2', title: 'auth › breaks', file: '/ws/tests/example.spec.ts', line: 25, status: 'failed', durationMs: 95 },
    ],
  };

  test('returns running status when a matching test is executing', () => {
    const status = lookupTestRunStatus(runningSummary, true, '/ws/tests/auth.spec.ts', 9, ['authentication', 'logs in']);
    assert.deepStrictEqual(status, { status: 'running' });
  });

  test('does not use another suite short title or another declaration column', () => {
    const summary: CompanionRunSummary = { ...finishedSummary, failures: [], tests: [
      { id: 'a', file: '/ws/test.spec.ts', line: 5, column: 1, title: 'A › duplicate', titlePath: ['A', 'duplicate'], status: 'passed' },
      { id: 'b', file: '/ws/test.spec.ts', line: 12, column: 1, title: 'B › duplicate', titlePath: ['B', 'duplicate'], status: 'failed' },
    ] };
    assert.strictEqual(lookupTestRunStatus(summary, false, '/ws/test.spec.ts', 11, ['B', 'duplicate'], 1)?.status, 'failed');
    assert.strictEqual(lookupTestRunStatus(summary, false, '/ws/test.spec.ts', 4, ['B', 'duplicate'], 1), undefined);
    assert.strictEqual(lookupTestRunStatus(summary, false, '/ws/test.spec.ts', 4, ['A', 'duplicate'], 20), undefined);
  });

  test('returns undefined when no matching test is executing in active run', () => {
    const status = lookupTestRunStatus(runningSummary, true, '/ws/tests/auth.spec.ts', 20, ['authentication', 'other']);
    assert.strictEqual(status, undefined);
  });

  test('returns a completed result immediately while another test is running', () => {
    const summary: CompanionRunSummary = {
      ...runningSummary,
      passed: 1,
      completedTests: 1,
      activeTests: 1,
      tests: [
        { id: '1', title: 'authentication › logs in', file: '/ws/tests/auth.spec.ts', line: 10, status: 'running' },
        { id: '2', title: 'authentication › loads profile', file: '/ws/tests/auth.spec.ts', line: 20, status: 'passed', durationMs: 25 },
      ],
    };
    const status = lookupTestRunStatus(summary, true, '/ws/tests/auth.spec.ts', 19, ['authentication', 'loads profile']);
    assert.deepStrictEqual(status, { status: 'passed', durationMs: 25 });
  });

  test('does not expose a persisted running summary when no process is active', () => {
    const status = lookupTestRunStatus(runningSummary, false, '/ws/tests/auth.spec.ts', 9, ['authentication', 'logs in']);
    assert.strictEqual(status, undefined);
  });

  test('returns passed status with duration from latest finished run', () => {
    const status = lookupTestRunStatus(finishedSummary, false, '/ws/tests/example.spec.ts', 14, ['auth', 'works']);
    assert.deepStrictEqual(status, { status: 'passed', durationMs: 42 });
  });

  test('returns failed status with failure record from latest finished run', () => {
    const status = lookupTestRunStatus(finishedSummary, false, '/ws/tests/example.spec.ts', 24, ['auth', 'breaks']);
    assert.strictEqual(status?.status, 'failed');
    assert.strictEqual(status?.failure?.message, 'assert error');
  });

  test('returns flaky status with duration from latest finished run', () => {
    const flakySummary: CompanionRunSummary = {
      ...finishedSummary,
      id: 'run-3',
      flaky: 1,
      tests: [
        { id: '1', title: 'auth › flaky test', file: '/ws/tests/example.spec.ts', line: 30, status: 'flaky', durationMs: 88 },
      ],
    };
    const status = lookupTestRunStatus(flakySummary, false, '/ws/tests/example.spec.ts', 29, ['auth', 'flaky test']);
    assert.deepStrictEqual(status, { status: 'flaky', durationMs: 88 });
  });

  test('returns undefined for undefined summary or unrelated file', () => {
    assert.strictEqual(lookupTestRunStatus(undefined, false, '/ws/tests/auth.spec.ts', 10), undefined);
    assert.strictEqual(lookupTestRunStatus(finishedSummary, false, '/ws/tests/other.spec.ts', 10), undefined);
  });

  const works = { file: '/ws/tests/example.spec.ts', line: 14, titlePath: ['auth', 'works'] };
  const breaks = { ...works, line: 24, titlePath: ['auth', 'breaks'] };
  const [passed, failed] = finishedSummary.tests!;
  const rerun: CompanionRunSummary = {
    ...finishedSummary, id: 'rerun', startedAt: 2000, status: 'passed', failures: [],
    tests: [{ ...failed, status: 'passed', durationMs: 10 }],
  };

  test('retains untouched results and uses the latest matching run for output and duration', () => {
    const history = [rerun, finishedSummary];
    assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', () => false, works),
      { runId: finishedSummary.id, result: { status: 'passed', durationMs: 42 } });
    assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', () => false, breaks),
      { runId: rerun.id, result: { status: 'passed', durationMs: 10 } });
    assert.strictEqual(lookupRetainedTestStatus([rerun], 't1', () => false, works), undefined);
    assert.strictEqual(lookupRetainedTestStatus([], 't1', () => false, works), undefined);
  });

  test('keeps the original failure while another test runs, ignoring other configs and declarations', () => {
    const live = { ...rerun, status: 'running' as const, tests: [{ ...passed, status: 'running' as const }] };
    const other = { ...rerun, id: 'other', targetId: 'other' };
    const moved = { ...rerun, id: 'moved', tests: [{ ...rerun.tests![0], column: 12 }] };
    const history = [other, moved, live, finishedSummary];
    const isActive = (id: string) => id === live.id;
    assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', isActive, works),
      { runId: live.id, result: { status: 'running' } });
    assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', isActive, { ...breaks, column: 1 }),
      { runId: finishedSummary.id, result: { status: 'failed', durationMs: 95, failure: finishedSummary.failures[0] } });
    assert.strictEqual(lookupRetainedTestStatus(history, 'missing', isActive, breaks), undefined);
  });

  test('reports cancellation only for unfinished tests and links to the cancelled run', () => {
    for (const status of ['pending', 'running'] as const) {
      const cancelled: CompanionRunSummary = { ...rerun, status: 'cancelled', tests: [passed, { ...failed, status }] };
      const history = [cancelled, finishedSummary];
      assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', () => false, breaks),
        { runId: cancelled.id, result: { status: 'cancelled' } });
      assert.deepStrictEqual(lookupRetainedTestStatus(history, 't1', () => false, works),
        { runId: cancelled.id, result: { status: 'passed', durationMs: 42 } });
    }
  });

  test('never revives a stale result when the latest matching case is pending, skipped or incomplete', () => {
    for (const status of ['running', 'incomplete', 'passed'] as const) {
      const current: CompanionRunSummary = { ...rerun, status,
        tests: [{ ...passed, status: status === 'passed' ? 'skipped' : 'pending' }] };
      assert.strictEqual(lookupRetainedTestStatus([current, finishedSummary], 't1', () => status === 'running', works), undefined);
    }
  });

  test('combines generated cases using the newest result for each title at a shared declaration', () => {
    const original = { ...finishedSummary, failures: [], tests: [passed, { ...failed, line: passed.line }] };
    const latest = { ...rerun, tests: [{ ...rerun.tests![0], line: passed.line }] };
    const query = { ...works, titlePaths: [works.titlePath, breaks.titlePath] };
    assert.deepStrictEqual(lookupRetainedTestStatus([latest, original], 't1', () => false, query),
      { runId: latest.id, result: { status: 'passed', durationMs: 52 } });
    const flaky = { ...original, tests: [{ ...passed, status: 'flaky' as const }] };
    assert.deepStrictEqual(lookupRetainedTestStatus([latest, flaky], 't1', () => false, query),
      { runId: flaky.id, result: { status: 'flaky', durationMs: 52 } });
  });

  test('keeps legacy failure-only runs without borrowing a different case’s failure details', () => {
    const legacy = { ...finishedSummary, tests: undefined };
    assert.strictEqual(lookupRetainedTestStatus([legacy], 't1', () => false, breaks)?.result.failure,
      legacy.failures[0]);
    const otherCase = { ...finishedSummary, failures: [{ ...finishedSummary.failures[0], titlePath: ['other', 'breaks'] }] };
    const match = lookupRetainedTestStatus([otherCase], 't1', () => false, breaks);
    assert.strictEqual(match?.result.status, 'failed');
    assert.strictEqual(match?.result.failure, undefined);
  });
});

suite('withParsedReport', () => {
  test('aggregates repeat-each Flake Lab repetitions into a single test with flaky status', () => {
    const initialRun: CompanionRunSummary = {
      id: 'flake-1',
      kind: 'flake-lab',
      targetId: 't1',
      cwd: '/ws',
      status: 'running',
      startedAt: 1000,
      durationMs: 0,
      total: 5,
      passed: 0,
      failed: 0,
      skipped: 0,
      flaky: 0,
      failures: [],
      args: [],
      selection: { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      projects: [],
      repeatEach: 5,
      tests: [
        { id: 'tests/example.spec.ts:4:Math › adds numbers', title: 'Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'pending' },
      ],
    };

    const parsedReport = {
      total: 5,
      passed: 4,
      failed: 1,
      skipped: 0,
      flaky: 0,
      durationMs: 120,
      failures: [
        { title: 'Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, message: 'timeout' },
      ],
      tests: [
        { id: '1', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 20 },
        { id: '2', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 25 },
        { id: '3', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'failed' as const, durationMs: 30, message: 'timeout' },
        { id: '4', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 22 },
        { id: '5', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 23 },
      ],
    };

    const updated = withParsedReport(initialRun, parsedReport);
    assert.strictEqual(updated.total, 5);
    assert.strictEqual(updated.passed, 4);
    assert.strictEqual(updated.failed, 1);
    assert.strictEqual(updated.flaky, 1, 'Overall run detects 1 flaky test');
    assert.strictEqual(updated.tests?.length, 1, 'Aggregates to 1 test item');
    const test = updated.tests?.[0];
    assert.ok(test);
    assert.strictEqual(test.status, 'flaky');
    assert.strictEqual(test.totalRuns, 5);
    assert.strictEqual(test.completedRuns, 5);
    assert.strictEqual(test.activeRuns, 0);
    assert.strictEqual(test.passedRuns, 4);
    assert.strictEqual(test.failedRuns, 1);
    assert.strictEqual(test.skippedRuns, 0);
    assert.strictEqual(test.durationMs, 120);
    assert.strictEqual(test.message, 'timeout');
  });

  test('aggregates all passed repeat-each repetitions cleanly', () => {
    const initialRun: CompanionRunSummary = {
      id: 'flake-2',
      kind: 'flake-lab',
      targetId: 't1',
      cwd: '/ws',
      status: 'running',
      startedAt: 1000,
      durationMs: 0,
      total: 3,
      passed: 0,
      failed: 0,
      skipped: 0,
      flaky: 0,
      failures: [],
      args: [],
      selection: { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      projects: [],
      repeatEach: 3,
    };

    const parsedReport = {
      total: 3,
      passed: 3,
      failed: 0,
      skipped: 0,
      flaky: 0,
      durationMs: 60,
      failures: [],
      tests: [
        { id: '1', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 20 },
        { id: '2', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 20 },
        { id: '3', title: 'tests/example.spec.ts › Math › adds numbers', file: '/ws/tests/example.spec.ts', line: 4, status: 'passed' as const, durationMs: 20 },
      ],
    };

    const updated = withParsedReport(initialRun, parsedReport);
    assert.strictEqual(updated.flaky, 0);
    assert.strictEqual(updated.tests?.[0].status, 'passed');
    assert.strictEqual(updated.tests?.[0].totalRuns, 3);
    assert.strictEqual(updated.tests?.[0].completedRuns, 3);
    assert.strictEqual(updated.tests?.[0].passedRuns, 3);
  });

  test('counts a recovered flaky repetition as passed and flaky', () => {
    const updated = withParsedReport({
      ...runForParsedReport(),
      total: 1,
    }, {
      total: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      flaky: 1,
      durationMs: 20,
      failures: [],
      tests: [
        { id: '1', title: 'Math › retries', file: '/ws/tests/example.spec.ts', line: 8, status: 'flaky', durationMs: 20 },
      ],
    });

    assert.strictEqual(updated.tests?.[0].status, 'flaky');
    assert.strictEqual(updated.tests?.[0].passedRuns, 1);
    assert.strictEqual(updated.tests?.[0].failedRuns, 0);
    assert.strictEqual(updated.tests?.[0].flakyRuns, 1);
  });

  test('resolves relative report roots from the run directory and trace attachments from cwd', () => {
    const cwd = path.resolve('Project A');
    const file = path.join(cwd, 'integration', 'case.spec.ts');
    const live = { id: 'live', title: 'example', file, line: 3, status: 'running' as const };
    const updated = withParsedReport({ ...runForParsedReport(), cwd, tests: [live] }, {
      rootDir: 'integration', total: 1, passed: 0, failed: 1, skipped: 0, flaky: 0, durationMs: 12,
      failures: [{ title: 'example', file: 'case.spec.ts', line: 3, message: 'failure' }],
      tests: [{ ...live, id: 'reported', file: './case.spec.ts', status: 'failed', tracePaths: ['artifacts/trace.zip'] }],
    });
    assert.strictEqual(updated.tests?.length, 1);
    assert.strictEqual(updated.tests?.[0].id, 'live');
    assert.strictEqual(updated.tests?.[0].status, 'failed');
    assert.strictEqual(updated.failures[0].file, file);
    assert.deepStrictEqual(updated.tests?.[0].tracePaths, [path.join(cwd, 'artifacts', 'trace.zip')]);
  });

  test('reconciles rootDir-relative JSON paths with the existing live row', () => {
    const initialRun: CompanionRunSummary = {
      ...runForParsedReport(),
      total: 1,
      tests: [{
        id: 'live-row',
        title: 'Math › adds',
        file: '/ws/tests/example.spec.ts',
        line: 4,
        status: 'running',
        totalRuns: 1,
        activeRuns: 1,
      }],
    };
    const updated = withParsedReport(initialRun, {
      rootDir: '/ws/tests',
      total: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
      flaky: 0,
      durationMs: 18,
      failures: [],
      tests: [{
        id: 'json-row',
        title: 'example.spec.ts › Math › adds',
        file: 'example.spec.ts',
        line: 4,
        status: 'passed',
        durationMs: 18,
      }],
    });

    assert.strictEqual(updated.tests?.length, 1);
    assert.strictEqual(updated.tests?.[0].id, 'live-row');
    assert.strictEqual(updated.tests?.[0].title, 'Math › adds');
    assert.strictEqual(updated.tests?.[0].file, '/ws/tests/example.spec.ts');
    assert.strictEqual(updated.tests?.[0].status, 'passed');
    assert.strictEqual(updated.tests?.[0].activeRuns, 0);
    assert.strictEqual(updated.tests?.[0].completedRuns, 1);
  });
});

suite('isTitleMatch', () => {
  test('matches identical and tag-stripped titles', () => {
    assert.strictEqual(isTitleMatch('Suite › test @smoke', 'Suite › test'), true);
    assert.strictEqual(isTitleMatch('example.spec.ts › Math › adds', 'Math › adds'), true);
  });

  test('does not cross-match a nested test with a top-level test of the same name', () => {
    assert.strictEqual(isTitleMatch('example.spec.ts › duplicate title', 'example.spec.ts › dup › duplicate title'), false);
    assert.strictEqual(isTitleMatch('duplicate title', 'dup › duplicate title'), false);
  });
});

function runForParsedReport(): CompanionRunSummary {
  return {
    id: 'parsed-run',
    kind: 'flake-lab',
    targetId: 't1',
    cwd: '/ws',
    status: 'running',
    startedAt: 1000,
    durationMs: 0,
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    failures: [],
    args: [],
    selection: { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
    projects: [],
  };
}
