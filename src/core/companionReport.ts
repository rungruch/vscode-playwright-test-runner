import * as path from 'path';
import { legacyTitle, sameTitlePath, SourceTestIndex } from './testIdentity';
import { terminalTestStatus } from './testOutcome';
import { CompanionFailure, CompanionRunSummary, CompanionTestItem, CompanionTestStatus } from './companionTypes';

interface JsonResultError {
  message?: string;
  stack?: string;
  value?: string;
}

interface JsonResult {
  status?: string;
  duration?: number;
  error?: JsonResultError;
  errors?: JsonResultError[];
  attachments?: Array<{ name?: string; path?: string }>;
}

interface JsonTest {
  projectName?: string;
  expectedStatus?: string;
  status?: string;
  results?: JsonResult[];
}

interface JsonSpec {
  id?: string;
  title?: string;
  file?: string;
  line?: number;
  column?: number;
  ok?: boolean;
  tests?: JsonTest[];
}

export interface JsonSuite {
  title?: string;
  file?: string;
  line?: number;
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}

interface JsonStats {
  startTime?: string;
  duration?: number;
  expected?: number;
  unexpected?: number;
  flaky?: number;
  skipped?: number;
}

interface JsonReport {
  config?: { rootDir?: string };
  suites?: JsonSuite[];
  errors?: JsonResultError[];
  stats?: JsonStats;
}

export interface ParsedCompanionReport {
  rootDir?: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  durationMs: number;
  failures: CompanionFailure[];
  tests: CompanionTestItem[];
}

/** Parses the stable subset of Playwright's JSON reporter output. */
export function parseCompanionJsonReport(text: string): ParsedCompanionReport | undefined {
  const report = parseJsonObject(text) as JsonReport | undefined;
  if (!report || !Array.isArray(report.suites)) {
    return undefined;
  }
  const summary: ParsedCompanionReport = {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    durationMs: 0,
    failures: [],
    tests: [],
  };
  if (typeof report.config?.rootDir === 'string') {
    summary.rootDir = report.config.rootDir;
  }
  for (const suite of report.suites) {
    visitSuite(suite, [], undefined, undefined, summary);
  }
  if (report.stats) {
    if (typeof report.stats.flaky === 'number' && report.stats.flaky > summary.flaky) {
      summary.flaky = report.stats.flaky;
    }
    if (typeof report.stats.duration === 'number' && report.stats.duration > summary.durationMs) {
      summary.durationMs = Math.round(report.stats.duration);
    }
  }
  if (Array.isArray(report.errors) && report.errors.length > 0) {
    for (const err of report.errors) {
      const msg = err.message ?? err.stack ?? err.value;
      if (msg) {
        summary.failures.push({
          title: 'Global error',
          message: msg,
        });
      }
    }
  }
  return summary;
}

/** Adds a parsed report to a persisted run while retaining execution state and aggregating repetitions. */
export function withParsedReport(
  run: CompanionRunSummary,
  parsed: ParsedCompanionReport | undefined,
): CompanionRunSummary {
  if (!parsed) {
    return run;
  }

  // Reported sources are relative to rootDir. Attachments are relative to the CLI working directory.
  const rootDir = path.resolve(run.cwd, parsed.rootDir ?? '');
  const fileCache = new Map<string, string>();
  const resolveReportFile = (file: string | undefined): string | undefined => {
    if (!file) {
      return undefined;
    }
    let resolved = fileCache.get(file);
    if (resolved === undefined) {
      resolved = path.resolve(rootDir, file);
      fileCache.set(file, resolved);
    }
    return resolved;
  };

  const parsedTests = parsed.tests.map((test) => ({
    ...test,
    file: resolveReportFile(test.file),
    ...(test.tracePaths ? { tracePaths: test.tracePaths.map((file) => path.resolve(run.cwd, file)) } : {}),
  }));
  const parsedFailures = parsed.failures.map((failure) => ({
    ...failure,
    file: resolveReportFile(failure.file),
  }));

  // Aggregate multiple projects/repetitions of the same source test.
  const aggregatedParsed: CompanionTestItem[] = [];
  const aggregates = new SourceTestIndex<CompanionTestItem>((test) => test, run.cwd);
  for (const parsedTest of parsedTests) {
    let aggregate = aggregates.find(parsedTest);
    if (!aggregate) {
      aggregate = {
        ...parsedTest,
        status: 'pending',
        durationMs: 0,
        totalRuns: 0,
        completedRuns: 0,
        activeRuns: 0,
        passedRuns: 0,
        failedRuns: 0,
        skippedRuns: 0,
        flakyRuns: 0,
      };
      aggregatedParsed.push(aggregate);
      aggregates.add(aggregate);
    }

    aggregate.totalRuns = (aggregate.totalRuns ?? 0) + 1;
    if (parsedTest.tracePaths?.length) {
      aggregate.tracePaths = [...new Set([...(aggregate.tracePaths ?? []), ...parsedTest.tracePaths])];
    }
    aggregate.completedRuns = (aggregate.completedRuns ?? 0) + 1;
    aggregate.durationMs = (aggregate.durationMs ?? 0) + (parsedTest.durationMs ?? 0);
    if (parsedTest.status === 'passed') {
      aggregate.passedRuns = (aggregate.passedRuns ?? 0) + 1;
    } else if (parsedTest.status === 'failed') {
      aggregate.failedRuns = (aggregate.failedRuns ?? 0) + 1;
    } else if (parsedTest.status === 'flaky') {
      aggregate.passedRuns = (aggregate.passedRuns ?? 0) + 1;
      aggregate.flakyRuns = (aggregate.flakyRuns ?? 0) + 1;
    } else if (parsedTest.status === 'skipped') {
      aggregate.skippedRuns = (aggregate.skippedRuns ?? 0) + 1;
    }
    if (parsedTest.message && !aggregate.message) {
      aggregate.message = parsedTest.message;
    }
  }

  for (const aggregate of aggregatedParsed) {
    aggregate.status = aggregateStatus(aggregate);
  }

  const mergedTests = run.tests ? run.tests.map((t) => ({ ...t })) : [];
  const mergeIndex = new SourceTestIndex<{ test: CompanionTestItem; index: number }>((entry) => entry.test, run.cwd);
  mergedTests.forEach((test, index) => mergeIndex.add({ test, index }));
  if (aggregatedParsed.length > 0) {
    for (const aggTest of aggregatedParsed) {
      const idx = mergeIndex.find(aggTest)?.index ?? -1;
      if (idx >= 0) {
        const existing = mergedTests[idx];
        mergedTests[idx] = {
          ...existing,
          ...aggTest,
          id: existing.id,
          title: existing.title,
          file: existing.file ?? aggTest.file,
          line: existing.line ?? aggTest.line,
          ...((existing.tracePaths?.length || aggTest.tracePaths?.length) ? {
            tracePaths: [...new Set([...(existing.tracePaths ?? []), ...(aggTest.tracePaths ?? [])])],
          } : {}),
        };
      } else {
        mergedTests.push(aggTest);
      }
    }
  }

  const detectedFlakeTests = aggregatedParsed.filter((test) => test.status === 'flaky').length;
  const totalFlaky = Math.max(parsed.flaky, detectedFlakeTests);

  return {
    ...run,
    total: Math.max(run.total, parsed.total),
    passed: parsed.passed,
    failed: parsed.failed,
    skipped: parsed.skipped,
    flaky: totalFlaky,
    durationMs: Math.max(run.durationMs, parsed.durationMs),
    failures: parsedFailures,
    tests: mergedTests.length > 0 ? mergedTests : run.tests,
    currentTest: undefined,
    completedTests: parsed.total,
    activeTests: 0,
  };
}

function aggregateStatus(test: CompanionTestItem): CompanionTestStatus {
  const passed = test.passedRuns ?? 0;
  const failed = test.failedRuns ?? 0;
  if ((test.flakyRuns ?? 0) > 0 || (passed > 0 && failed > 0)) {
    return 'flaky';
  }
  if (failed > 0) {
    return 'failed';
  }
  if (passed > 0) {
    return 'passed';
  }
  return (test.skippedRuns ?? 0) > 0 ? 'skipped' : 'pending';
}

export function isTitleMatch(a: string, b: string): boolean {
  return a === b || legacyTitle(a) === legacyTitle(b);
}

function visitSuite(
  suite: JsonSuite,
  parents: string[],
  inheritedFile: string | undefined,
  inheritedLine: number | undefined,
  summary: ParsedCompanionReport,
): void {
  const titlePath = suite.title ? [...parents, suite.title] : parents;
  const file = suite.file ?? inheritedFile;
  const line = suite.line ?? inheritedLine;
  for (const spec of suite.specs ?? []) {
    visitSpec(spec, titlePath, file, line, summary);
  }
  for (const child of suite.suites ?? []) {
    visitSuite(child, titlePath, file, line, summary);
  }
}

function visitSpec(
  spec: JsonSpec,
  parents: string[],
  inheritedFile: string | undefined,
  inheritedLine: number | undefined,
  summary: ParsedCompanionReport,
): void {
  const titlePath = spec.title ? [...parents, spec.title] : parents;
  const file = spec.file ?? inheritedFile;
  const line = spec.line ?? inheritedLine;
  for (const test of spec.tests ?? []) {
    const results = test.results ?? [];
    if (results.length === 0) {
      continue;
    }
    summary.total++;
    const totalDuration = results.reduce((duration, result) => duration + (result.duration ?? 0), 0);
    summary.durationMs += totalDuration;
    const final = results[results.length - 1];
    const statuses = results.map((result) => result.status ?? 'unknown');
    const recovered = final.status === 'passed' && statuses.slice(0, -1).some((status) => isFailure(status));
    const testStatus = terminalTestStatus(test.status, final.status, recovered);
    const isFlaky = testStatus === 'flaky';
    if (isFlaky) {
      summary.flaky++;
    }
    const testTitle = titlePath.join(' › ') || 'Unnamed Playwright test';
    const diagnosticResult = isFlaky
      ? results.find((result) => isFailure(result.status ?? 'unknown')) ?? final
      : final;
    const tracePaths = [...new Set(results.flatMap((result) => (result.attachments ?? [])
      .flatMap((attachment) => attachment.name === 'trace' && typeof attachment.path === 'string' && attachment.path
        ? [attachment.path] : [])))];
    summary.tests.push({
      id: JSON.stringify([file, line, spec.column, sourceTitlePath(titlePath, file), test.projectName]),
      title: testTitle,
      titlePath: sourceTitlePath(titlePath, file),
      file,
      line,
      column: spec.column,
      status: testStatus,
      durationMs: totalDuration,
      message: testStatus === 'failed' || testStatus === 'flaky' ? errorMessage(diagnosticResult) : undefined,
      project: test.projectName,
      ...(tracePaths.length ? { tracePaths } : {}),
    });
    if (testStatus === 'passed' || testStatus === 'flaky') {
      summary.passed++;
    } else if (testStatus === 'skipped') {
      summary.skipped++;
    } else {
      summary.failed++;
      summary.failures.push({
        title: testTitle,
        titlePath: sourceTitlePath(titlePath, file),
        file,
        line,
        column: spec.column,
        message: errorMessage(final),
      });
    }
  }
}

function sourceTitlePath(titles: string[], file?: string): string[] {
  // A Windows file suite can still have backslashes when JSON file paths use forward slashes.
  if (file && titles.length > 1 && (titles[0].replaceAll('\\', '/') === file.replaceAll('\\', '/') || titles[0] === path.basename(file))) {
    return titles.slice(1);
  }
  return titles;
}

function isFailure(status: string): boolean {
  return status === 'failed' || status === 'timedOut' || status === 'interrupted';
}

function errorMessage(result: JsonResult): string | undefined {
  const error = result.error ?? result.errors?.[0];
  return error?.message ?? error?.stack ?? error?.value;
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return undefined;
    }
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

export interface TestRunStatus {
  status: 'running' | 'passed' | 'failed' | 'flaky' | 'cancelled';
  durationMs?: number;
  failure?: CompanionFailure;
}

/** Build indexes lazily, once per immutable run snapshot. */
const statusIndexes = new WeakMap<CompanionRunSummary, {
  tests: SourceTestIndex<CompanionTestItem>;
  failures: SourceTestIndex<CompanionFailure>;
}>();

function indexesFor(summary: CompanionRunSummary) {
  let indexes = statusIndexes.get(summary);
  if (!indexes) {
    indexes = {
      tests: new SourceTestIndex((test: CompanionTestItem) => test, summary.cwd),
      failures: new SourceTestIndex((failure: CompanionFailure) => failure, summary.cwd),
    };
    for (const test of summary.tests ?? []) {
      indexes.tests.add(test);
    }
    for (const failure of summary.failures) {
      indexes.failures.add(failure);
    }
    statusIndexes.set(summary, indexes);
  }
  return indexes;
}

interface StatusQuery {
  file: string;
  line: number;
  column?: number;
  titlePath?: string[];
  titlePaths?: string[][];
}

function failureFor(index: SourceTestIndex<CompanionFailure>, query: CompanionFailure): CompanionFailure | undefined {
  const exact = index.find(query);
  if (exact) { return exact; }
  // Older reports can omit the column or use just the leaf title for the failure.
  const rows = index.atLocation(query);
  if (rows.length !== 1) { return undefined; }
  const path = rows[0].titlePath;
  return !path || (query.titlePath && sameTitlePath(path, query.titlePath)) ? rows[0] : undefined;
}

/** Resolve each case against newest-first history before combining a generated declaration. */
export function lookupRetainedTestStatus(
  history: readonly CompanionRunSummary[],
  targetId: string,
  isActive: (runId: string) => boolean,
  { file, line, column, titlePath, titlePaths }: StatusQuery,
): { runId: string; result: TestRunStatus } | undefined {
  let remaining: readonly (string[] | undefined)[] = titlePaths && titlePaths.length > 1 ? titlePaths : [titlePath];
  const runByStatus = new Map<CompanionTestStatus | 'cancelled', string>();
  let failure: CompanionFailure | undefined;
  let durationMs: number | undefined;
  for (const run of history) {
    if (run.targetId !== targetId || (run.status === 'running' && !isActive(run.id))) { continue; }
    const indexes = indexesFor(run);
    const missing: (string[] | undefined)[] = [];
    for (const titles of remaining) {
      const query = { file, line: line + 1, column, titlePath: titles, title: titles?.join(' › ') ?? '' };
      const exact = indexes.tests.find(query);
      const candidates = exact ? [exact] : titles ? [] : indexes.tests.atLocation(query);
      if (!candidates.length) {
        const legacyFailure = indexes.failures.find(query);
        if (!legacyFailure) { missing.push(titles); continue; }
        if (!runByStatus.has('failed')) {
          runByStatus.set('failed', run.id);
          failure = legacyFailure;
        }
      }
      // A skipped or unfinished match also owns its case. Never revive an older pass or failure.
      for (const test of candidates) {
        if (test.status === 'running' && run.status === 'running') {
          return { runId: run.id, result: { status: 'running' } };
        }
        const status = run.status === 'cancelled' && (test.status === 'pending' || test.status === 'running')
          ? 'cancelled' : test.status;
        if (test.durationMs !== undefined) { durationMs = (durationMs ?? 0) + test.durationMs; }
        if (runByStatus.has(status)) { continue; }
        runByStatus.set(status, run.id);
        if (status === 'failed') {
          failure = exact ? failureFor(indexes.failures, query) : indexes.failures.find(query);
        }
      }
    }
    if (!missing.length) { break; }
    remaining = missing;
  }
  const failedId = runByStatus.get('failed');
  const passedId = runByStatus.get('passed');
  const flakyId = runByStatus.get('flaky') ?? (passedId ? failedId : undefined);
  if (flakyId) { return { runId: flakyId, result: { status: 'flaky', durationMs } }; }
  if (failedId) { return { runId: failedId, result: { status: 'failed', durationMs, failure } }; }
  const cancelledId = runByStatus.get('cancelled');
  if (cancelledId) { return { runId: cancelledId, result: { status: 'cancelled' } }; }
  if (runByStatus.size === 1 && passedId) {
    return { runId: passedId, result: { status: 'passed', durationMs } };
  }
  return undefined;
}

export function lookupTestRunStatus(
  summary: CompanionRunSummary | undefined,
  hasActiveRun: boolean,
  file: string,
  line: number,
  titlePath?: string[],
  column?: number,
  titlePaths?: string[][],
): TestRunStatus | undefined {
  return summary && lookupRetainedTestStatus([summary], summary.targetId, () => hasActiveRun,
    { file, line, titlePath, column, titlePaths })?.result;
}
