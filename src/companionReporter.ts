import { writeFile } from 'node:fs/promises';
import { relative } from 'node:path';
import type { JsonSuite } from './core/companionReport';
import {
  COMPANION_REPORTER_EVENT_PREFIX,
  COMPANION_REPORTER_EVENT_VERSION,
  COMPANION_REPORTER_RESULT_ENV,
  COMPANION_REPORTER_RUN_ID_ENV,
  COMPANION_REPORTER_STEPS_ENV,
  CompanionReporterEvent,
  CompanionReporterTest,
} from './core/companionLive';

interface ReporterProject {
  name: string;
}

interface ReporterSuite {
  title: string;
  suites: ReporterSuite[];
  tests: ReporterTestCase[];
  allTests(): ReporterTestCase[];
}

interface ReporterTestCase {
  id: string;
  title: string;
  location?: { file?: string; line?: number; column?: number };
  parent: { project(): ReporterProject | undefined };
  repeatEachIndex?: number;
  retries: number;
  results: ReporterTestResult[];
  titlePath(): string[];
  outcome(): string;
}

interface ReporterTestResult {
  retry?: number;
  workerIndex?: number;
  status?: string;
  duration?: number;
  error?: { message?: string; stack?: string; value?: string };
  errors?: Array<{ message?: string; stack?: string; value?: string }>;
  attachments?: Array<{ name: string; path?: string }>;
}

interface ReporterTestStep {
  title: string;
  category: string;
  duration: number;
  location?: { file?: string; line?: number; column?: number };
  titlePath?(): string[];
  error?: { message?: string };
}

/** Playwright-side reporter that emits private lifecycle events for managed sidebar runs. */
export default class CompanionReporter {
  private readonly runId = process.env[COMPANION_REPORTER_RUN_ID_ENV];
  private readonly resultFile = process.env[COMPANION_REPORTER_RESULT_ENV];
  private readonly errors: { message?: string }[] = [];
  private report?: { rootDir: string; suite: ReporterSuite };
  private readonly collectSteps = process.env[COMPANION_REPORTER_STEPS_ENV] === '1';
  private readonly stepIds = new WeakMap<ReporterTestStep, string>();
  private nextStepId = 0;

  onBegin(config: { rootDir: string }, suite: ReporterSuite): void {
    if (!this.runId) {
      return;
    }
    if (this.resultFile) {
      this.report = { rootDir: config.rootDir, suite };
    }
    const tests = suite.allTests().map((test) => reporterTest(test));
    this.emit({
      version: COMPANION_REPORTER_EVENT_VERSION,
      runId: this.runId,
      type: 'plan',
      total: tests.length,
      tests,
    });
  }

  onError(error: { message?: string; stack?: string; value?: string }): void {
    this.errors.push({ message: error.message ?? error.stack ?? error.value });
  }

  async onEnd(result: { duration: number }): Promise<void> {
    if (!this.resultFile || !this.report) { return; }
    // Write the subset used by the runner without redirecting the project's own JSON reporter.
    const { rootDir, suite } = this.report;
    const suites = suite.suites.flatMap(project => project.suites.map(file => reportSuite(file, rootDir)));
    await writeFile(this.resultFile, JSON.stringify({
      config: { rootDir }, suites, errors: this.errors, stats: { duration: result.duration },
    }));
  }

  onTestBegin(test: ReporterTestCase, result: ReporterTestResult): void {
    if (!this.runId) {
      return;
    }
    this.emit({
      version: COMPANION_REPORTER_EVENT_VERSION,
      runId: this.runId,
      type: 'testBegin',
      test: reporterTest(test),
      retry: result.retry ?? 0,
      workerIndex: result.workerIndex ?? -1,
    });
  }

  onTestEnd(test: ReporterTestCase, result: ReporterTestResult): void {
    if (!this.runId) {
      return;
    }
    this.emit({
      version: COMPANION_REPORTER_EVENT_VERSION,
      runId: this.runId,
      type: 'testEnd',
      test: reporterTest(test),
      retry: result.retry ?? 0,
      workerIndex: result.workerIndex ?? -1,
      status: result.status ?? 'unknown',
      outcome: test.outcome(),
      durationMs: result.duration ?? 0,
      error: reporterError(result),
      willRetry: test.outcome() === 'unexpected' && test.results.length <= test.retries,
    });
  }

  onStepBegin(test: ReporterTestCase, result: ReporterTestResult, step: ReporterTestStep): void {
    if (!this.runId || !this.collectSteps || !step.location?.file || !step.location?.line) {
      return;
    }
    const stepId = `${test.id}:${result.retry ?? 0}:${result.workerIndex ?? -1}:${++this.nextStepId}`;
    this.stepIds.set(step, stepId);
    this.emit({
      version: COMPANION_REPORTER_EVENT_VERSION,
      runId: this.runId,
      type: 'stepBegin',
      testId: test.id,
      stepId,
      title: step.title,
      category: step.category,
      location: step.location,
    });
  }

  onStepEnd(test: ReporterTestCase, _result: ReporterTestResult, step: ReporterTestStep): void {
    const stepId = this.collectSteps ? this.stepIds.get(step) : undefined;
    if (!this.runId || !stepId) {
      return;
    }
    this.stepIds.delete(step);
    this.emit({
      version: COMPANION_REPORTER_EVENT_VERSION,
      runId: this.runId,
      type: 'stepEnd',
      testId: test.id,
      stepId,
      durationMs: step.duration,
      error: step.error?.message,
    });
  }

  printsToStdio(): boolean {
    return false;
  }

  private emit(event: CompanionReporterEvent): void {
    process.stdout.write(`${COMPANION_REPORTER_EVENT_PREFIX}${JSON.stringify(event)}\n`);
  }
}

function reportSuite(suite: ReporterSuite, rootDir: string): JsonSuite {
  return {
    title: suite.title,
    suites: suite.suites.map(child => reportSuite(child, rootDir)),
    specs: suite.tests.map(test => ({
      title: test.title,
      file: test.location?.file && relative(rootDir, test.location.file).replaceAll('\\', '/'),
      line: test.location?.line,
      column: test.location?.column,
      tests: [{
        projectName: test.parent.project()?.name,
        status: test.outcome(),
        results: test.results.map(result => ({
          status: result.status, duration: result.duration, error: result.error, errors: result.errors,
          attachments: result.attachments?.filter(a => a.name === 'trace' && a.path).map(({ name, path }) => ({ name, path })),
        })),
      }],
    })),
  };
}

function reporterTest(test: ReporterTestCase): CompanionReporterTest {
  const titlePath = test.titlePath();
  const titleParts = titlePath.length >= 4 ? titlePath.slice(3) : [test.title];
  return {
    id: test.id,
    titlePath: titleParts,
    column: test.location?.column,
    title: titleParts.join(' › ') || test.title,
    file: test.location?.file,
    line: test.location?.line,
    project: test.parent.project()?.name,
    repeatEachIndex: test.repeatEachIndex,
    retries: test.retries,
  };
}

function reporterError(result: ReporterTestResult): string | undefined {
  const error = result.error ?? result.errors?.[0];
  return error?.message ?? error?.stack ?? error?.value;
}
