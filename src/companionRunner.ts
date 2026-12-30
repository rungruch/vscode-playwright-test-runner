import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { CompanionOutput } from './companionOutput';
import {
  lookupRetainedTestStatus,
  parseCompanionJsonReport,
  TestRunStatus,
  withParsedReport,
} from './core/companionReport';
import {
  CompanionLiveRunTracker,
  CompanionReporterEventDecoder,
  COMPANION_REPORTER_RUN_ID_ENV,
  COMPANION_REPORTER_STEPS_ENV,
  projectReporterEnvironment,
} from './core/companionLive';
import { CompanionCliRunRequest, CompanionRunSummary } from './core/companionTypes';
import { combineRunBatches } from './core/companionBatches';
import { quoteForTerminal } from './core/terminalQuote';
import { spawnCommand } from './executor';
import { ExecutionDecorationsManager } from './executionDecorations';
import { isMissingBrowserError } from './core/installCommands';
import { notifyMissingBrowser } from './installer';
import { RunTarget } from './runTarget';
import { Settings } from './settings';

export { TestRunStatus };

const LATEST_RUN_STATE_KEY = 'companion.latestRun';
const RUN_HISTORY_STATE_KEY = 'companion.runHistory';
const OUTPUT_TAIL_LIMIT = 24_000;
const LIVE_UPDATE_INTERVAL_MS = 100;

export interface CompanionTestsChange {
  runId?: string;
  targetId?: string;
  files?: readonly string[];
}

/**
 * Owns non-native execution. It intentionally never touches VS Code's
 * Testing API: Flake Lab and failed reruns are companion CLI sessions only.
 */
export class CompanionCliRunner implements vscode.Disposable {
  private readonly output: CompanionOutput;
  private readonly runTargets = new Map<string, RunTarget>();
  private readonly liveOutput = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<CompanionRunSummary | undefined>();
  private readonly testsEmitter = new vscode.EventEmitter<CompanionTestsChange>();
  private persistence: Promise<void> = Promise.resolve();
  private readonly liveTimers = new Set<NodeJS.Timeout>();
  private disposed = false;
  private readonly active = new Map<string, { cancel(): void }>();
  private readonly reporterPath: string;
  private latest: CompanionRunSummary | undefined;
  private history: CompanionRunSummary[] = [];

  readonly onDidChange = this.emitter.event;
  readonly onDidChangeTests = this.testsEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly executionDecorations?: ExecutionDecorationsManager,
    resolveTarget: (run: CompanionRunSummary) => RunTarget | undefined = () => undefined,
  ) {
    this.output = new CompanionOutput(vscode.window.createTerminal,
      (run) => this.runTargets.get(run.id) ?? resolveTarget(run));
    this.reporterPath = context.asAbsolutePath(path.join('dist', 'companionReporter.cjs'));
    this.latest = context.workspaceState.get<CompanionRunSummary>(LATEST_RUN_STATE_KEY);
    const saved = context.workspaceState.get<CompanionRunSummary[]>(RUN_HISTORY_STATE_KEY);
    this.history = (Array.isArray(saved) ? saved : (this.latest ? [this.latest] : []))
      .sort((a, b) => b.startedAt - a.startedAt).map((run) => run.status === 'running' ? {
        ...run, status: 'incomplete', activeTests: 0, currentTest: undefined,
        tests: run.tests?.map((test) => test.status === 'running' ? { ...test, status: 'pending', activeRuns: 0 } : test),
      } : run);
    this.latest = this.history[0];
  }

  get latestRun(): CompanionRunSummary | undefined {
    return this.latest;
  }

  get runs(): readonly CompanionRunSummary[] {
    return this.history;
  }

  get hasActiveRun(): boolean {
    return this.active.size > 0;
  }

  testStatusFor(
    file: string,
    line: number,
    titlePath?: string[],
    targetId?: string,
    column?: number,
    titlePaths?: string[][],
  ): (TestRunStatus & { runId: string }) | undefined {
    const owner = targetId ?? this.latest?.targetId;
    if (!owner) { return undefined; }
    const match = lookupRetainedTestStatus(this.history, owner, id => this.active.has(id),
      { file, line, titlePath, column, titlePaths });
    return match && { ...match.result, runId: match.runId };
  }

  async clearRuns(): Promise<void> {
    this.history = this.history.filter((run) => this.active.has(run.id));
    this.latest = this.history[0];
    this.emitter.fire(this.latest);
    this.testsEmitter.fire({});
    await this.persistState();
  }

  async run(target: RunTarget, request: CompanionCliRunRequest, cancellation?: vscode.CancellationToken): Promise<CompanionRunSummary> {
    if (this.disposed) {
      throw new Error('Companion runner has been disposed.');
    }
    const settings = new Settings(target.workspaceFolder.uri);
    const startedAt = request.startedAt ?? Date.now();
    const id = `${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
    const initialTests = request.initialTests ?? [];
    const repeatEach = request.repeatEach ?? 1;
    const initialTotal = request.kind === 'flake-lab' && repeatEach > 1
      ? Math.max(initialTests.length * repeatEach, initialTests.length)
      : initialTests.length;
    let summary: CompanionRunSummary = {
      id,
      kind: request.kind,
      targetId: request.targetId,
      configFile: request.configFile,
      cwd: request.cwd,
      status: 'running',
      startedAt,
      durationMs: 0,
      total: initialTotal,
      passed: 0,
      failed: 0,
      skipped: 0,
      flaky: 0,
      failures: [],
      args: request.args,
      selection: request.selection,
      projects: request.projects,
      tests: initialTests.length > 0 ? initialTests.map((t) => ({
        ...t,
        totalRuns: request.kind === 'flake-lab' ? repeatEach : 1,
        completedRuns: 0,
        activeRuns: 0,
        passedRuns: 0,
        failedRuns: 0,
        skippedRuns: 0,
        flakyRuns: 0,
      })) : undefined,
      completedTests: 0,
      activeTests: 0,
      repeatEach: request.repeatEach,
    };
    const source = new vscode.CancellationTokenSource();
    const cancellationListener = cancellation?.onCancellationRequested(() => source.cancel());
    if (cancellation?.isCancellationRequested) {
      source.cancel();
    }
    this.active.set(id, { cancel: () => source.cancel() });
    this.runTargets.set(id, target);
    // Publish synchronously; storage is serialized separately from process startup.
    void this.persist(summary, settings.sidebarHistorySize);
    if (settings.companionShowCliOutput === 'on-run') {
      void this.showOutput(id);
    }

    this.executionDecorations?.beginRun(id);
    const collectSteps = this.executionDecorations?.isEnabled ?? false;
    const baseSummary = summary;
    let currentBatch = summary;
    const completedBatches: CompanionRunSummary[] = [];
    let queuedTests: NonNullable<CompanionRunSummary['tests']> = [];
    let tempDirectory: string | undefined;
    let collectedOutput = '';
    let batchOutput = '';
    const decoder = new CompanionReporterEventDecoder(id);
    let liveTracker = new CompanionLiveRunTracker(target.cwd, summary.tests);
    // --reporter replaces the project's reporters, including any configured HTML output.
    const useProjectReporters = request.kind === 'companion-run' && Boolean(target.configFile);
    const reporterArgs = useProjectReporters ? [] : [`--reporter=list,json,${this.reporterPath}`];
    const commandPreview = (args: string[]) => quoteForTerminal(target.cli.executable,
      [...target.cli.argsPrefix, ...args, ...reporterArgs]);
    const appendVisible = (text: string) => {
      if (!text || this.disposed) {
        return;
      }
      collectedOutput = trimOutput(`${collectedOutput}${text}`);
      batchOutput = trimOutput(`${batchOutput}${text}`);
      this.liveOutput.set(id, collectedOutput);
      this.output.append(id, text);
    };
    appendVisible(`\x1b[2m${commandPreview(request.args)}\x1b[0m\n\n`);
    const publishLive = (next: CompanionRunSummary) => {
      if (next === currentBatch) {
        return;
      }
      currentBatch = next;
      summary = { ...combineRunBatches(baseSummary, completedBatches, next, queuedTests), output: collectedOutput };
      this.updateSummary(summary, settings.sidebarHistorySize);
    };
    let liveTimer: NodeJS.Timeout | undefined;
    const clearLiveTimer = () => {
      if (liveTimer) {
        clearTimeout(liveTimer);
        this.liveTimers.delete(liveTimer);
        liveTimer = undefined;
      }
    };
    const scheduleLive = () => {
      if (liveTimer || this.disposed) {
        return;
      }
      liveTimer = setTimeout(() => {
        clearLiveTimer();
        publishLive(liveTracker.snapshot(currentBatch, Date.now() - startedAt));
        if (this.executionDecorations?.isEnabled) {
          this.executionDecorations.updateSteps(id, liveTracker.getActiveSteps(), liveTracker.getCompletedSteps());
        }
      }, LIVE_UPDATE_INTERVAL_MS);
      this.liveTimers.add(liveTimer);
    };
    const appendStdout = (text: string) => {
      const decoded = decoder.push(text);
      appendVisible(decoded.output);
      if (decoded.events.length > 0) {
        const events = this.executionDecorations?.isEnabled ? decoded.events
          : decoded.events.filter((event) => event.type !== 'stepBegin' && event.type !== 'stepEnd');
        if (liveTracker.ingest(events)) {
          scheduleLive();
        }
      }
      if (isMissingBrowserError(text)) {
        void notifyMissingBrowser(target.workspaceFolder);
      }
    };
    try {
      if (source.token.isCancellationRequested || this.disposed) {
        summary = { ...summary, status: 'cancelled' };
        this.active.delete(id);
        await this.persist(summary, settings.sidebarHistorySize);
        return summary;
      }
      tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-codelens-run-'));
      if (source.token.isCancellationRequested || this.disposed) {
        summary = { ...summary, status: 'cancelled' };
        this.active.delete(id);
        await this.persist(summary, settings.sidebarHistorySize);
        return summary;
      }
      const batches = request.batches?.length ? request.batches : [{ args: request.args, selection: request.selection, initialTests }];
      let cancelled = false;
      let failedProcess = false;
      for (const [index, batch] of batches.entries()) {
        batchOutput = '';
        queuedTests = batches.slice(index + 1).flatMap((batch) => batch.initialTests);
        if (request.batches?.length) {
          currentBatch = { ...baseSummary, total: batch.initialTests.length, tests: batch.initialTests,
            completedTests: 0, activeTests: 0, failures: [], passed: 0, failed: 0, skipped: 0, flaky: 0 };
          liveTracker = new CompanionLiveRunTracker(target.cwd, batch.initialTests);
          if (batches.length > 1) {
            appendVisible(`\nScope ${index + 1}/${batches.length}: ${commandPreview(batch.args)}\n`);
          }
        }
        const resultFile = path.join(tempDirectory, `result-${index}.json`);
        const running = spawnCommand(target.cli, [...batch.args, ...reporterArgs], {
          cwd: target.cwd,
          env: {
            ...request.env,
            FORCE_COLOR: '1',
            NO_COLOR: undefined,
            DEBUG_COLORS: undefined,
            PLAYWRIGHT_FORCE_TTY: '0',
            ...(useProjectReporters
              ? projectReporterEnvironment(this.reporterPath, resultFile)
              : { PLAYWRIGHT_JSON_OUTPUT_NAME: resultFile }),
            [COMPANION_REPORTER_RUN_ID_ENV]: id,
            [COMPANION_REPORTER_STEPS_ENV]: collectSteps ? '1' : '0',
          },
          cancellation: source.token,
          onStdout: appendStdout,
          onStderr: appendVisible,
        });
        const outcome = await running.outcome;
        clearLiveTimer();
        appendVisible(decoder.flush());
        currentBatch = liveTracker.finish(currentBatch, outcome.cancelled, Date.now() - startedAt);
        if (this.executionDecorations?.isEnabled) {
          this.executionDecorations.updateSteps(id, liveTracker.getActiveSteps(), liveTracker.getCompletedSteps());
        }
        const report = await readResult(resultFile) ?? batchOutput;
        if (!outcome.cancelled) {
          currentBatch = withParsedReport(currentBatch, parseCompanionJsonReport(report));
        }
        summary = combineRunBatches(baseSummary, completedBatches, currentBatch, queuedTests);
        cancelled = outcome.cancelled;
        failedProcess ||= outcome.exitCode !== 0;
        if (cancelled) { break; }
        completedBatches.push(currentBatch);
      }
      summary = {
        ...summary,
        durationMs: Math.max(summary.durationMs, Date.now() - startedAt),
        status: cancelled
          ? 'cancelled'
          : !failedProcess
            ? 'passed'
            : summary.total > 0
              ? 'failed'
              : 'incomplete',
        output: trimOutput(collectedOutput),
      };
      if (!this.disposed) {
        const color = summary.status === 'passed' ? (summary.flaky ? 33 : 32) : summary.status === 'cancelled' ? 33 : 31;
        appendVisible(`\n\x1b[1;${color}mCompanion run ${summary.status}: ${summary.passed}/${summary.total} passed, ${summary.failed} failed, ${summary.flaky} flaky.\x1b[0m\n`);
        summary.output = collectedOutput;
      }
      this.active.delete(id);
      await this.persist(summary, settings.sidebarHistorySize);
      if (!this.disposed && settings.companionShowCliOutput === 'on-failure' && (summary.status === 'failed' || summary.status === 'incomplete')) {
        this.output.show(summary);
      }
      return summary;
    } catch (error) {
      clearLiveTimer();
      currentBatch = liveTracker.finish(currentBatch, source.token.isCancellationRequested, Date.now() - startedAt);
      summary = combineRunBatches(baseSummary, completedBatches, currentBatch, queuedTests);
      summary = {
        ...summary,
        durationMs: Date.now() - startedAt,
        status: source.token.isCancellationRequested ? 'cancelled' : 'incomplete',
        output: collectedOutput,
      };
      if (!this.disposed) {
        appendVisible(`\n\x1b[31mCompanion run could not start: ${error instanceof Error ? error.message : String(error)}\x1b[0m\n`);
        summary.output = collectedOutput;
      }
      this.active.delete(id);
      await this.persist(summary, settings.sidebarHistorySize);
      if (!this.disposed && settings.companionShowCliOutput === 'on-failure') {
        this.output.show(summary);
      }
      return summary;
    } finally {
      this.executionDecorations?.finishRun(id);
      clearLiveTimer();
      cancellationListener?.dispose();
      source.dispose();
      this.active.delete(id);
      this.liveOutput.delete(id);
      if (tempDirectory) {
        await fs.rm(tempDirectory, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  cancel(runId?: string): void {
    if (runId) {
      this.active.get(runId)?.cancel();
      return;
    }
    for (const running of this.active.values()) {
      running.cancel();
    }
  }

  async showOutput(runId?: string): Promise<void> {
    const run = runId ? this.history.find((candidate) => candidate.id === runId) : this.latest;
    if (!run) {
      void vscode.window.showInformationMessage(runId ? 'This run is no longer retained in history.' : 'No companion CLI runs yet.');
      return;
    }
    this.output.show({ ...run, output: this.liveOutput.get(run.id) ?? run.output });
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    for (const timer of this.liveTimers) {
      clearTimeout(timer);
    }
    this.liveTimers.clear();
    this.liveOutput.clear();
    this.runTargets.clear();
    this.testsEmitter.dispose();
    this.output.dispose();
    this.emitter.dispose();
  }

  private updateSummary(summary: CompanionRunSummary, maxHistory: number): void {
    const existingIndex = this.history.findIndex((run) => run.id === summary.id);
    const updated = existingIndex < 0 ? [summary, ...this.history] : this.history.map((run) => run.id === summary.id ? summary : run);
    let completed = 0;
    this.history = updated.sort((a, b) => b.startedAt - a.startedAt).filter((run) => (
      this.active.has(run.id) || ++completed <= Math.max(1, maxHistory)
    ));
    this.latest = this.history[0];
    for (const runId of this.runTargets.keys()) {
      if (!this.history.some((run) => run.id === runId)) { this.runTargets.delete(runId); }
    }
    if (this.disposed) {
      return;
    }
    this.emitter.fire(summary);
    this.testsEmitter.fire({
      runId: summary.id,
      targetId: summary.targetId,
      // Evicting a run can remove lenses in files outside the new run's selection.
      files: this.history.length < updated.length ? undefined
        : [...new Set([...(summary.tests ?? []).flatMap((test) => test.file ? [test.file] : []), ...summary.selection.files])],
    });
  }

  private persist(summary: CompanionRunSummary, maxHistory: number = 3): Promise<void> {
    this.updateSummary(summary, maxHistory);
    return this.persistState();
  }

  private persistState(): Promise<void> {
    const latest = this.latest;
    const history = [...this.history];
    this.persistence = this.persistence.catch(() => undefined).then(async () => {
      await this.context.workspaceState.update(LATEST_RUN_STATE_KEY, latest);
      await this.context.workspaceState.update(RUN_HISTORY_STATE_KEY, history);
    }).catch((error: unknown) => {
      if (!this.disposed) {
        if (latest) { this.output.append(latest.id, `\nCould not save companion history: ${String(error)}\n`); }
      }
    });
    return this.persistence;
  }
}

async function readResult(file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

function trimOutput(value: string): string {
  return value.length > OUTPUT_TAIL_LIMIT ? value.slice(-OUTPUT_TAIL_LIMIT) : value;
}
