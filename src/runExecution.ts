import * as vscode from 'vscode';
import type { CommandDeps } from './commands';
import { CompanionCliRunRequest, CompanionRunSummary } from './core/companionTypes';
import { dispatchManagedRun } from './core/managedRunDispatch';
import { buildCompanionTestArguments, CompanionArgumentOptions, RunSelection } from './core/runArguments';
import { customRunControl } from './core/runControls';
import { completedRunTrace } from './core/runTrace';
import { supportsSnapshotUpdateModes, supportsUpdateSourceMethod } from './core/version';
import { currentTargets } from './runPreparation';
import { RunTarget } from './runTarget';
import { Settings } from './settings';
import { createCliTerminal } from './terminal';

type RunPlan = Omit<CompanionCliRunRequest, 'targetId' | 'configFile' | 'env' | 'cwd'>;

export async function executeRun(deps: CommandDeps, target: RunTarget, title: string, plan: RunPlan): Promise<void> {
  const settings = settingsFor(target);
  const autoTrace = plan.kind !== 'flake-lab' && settings.companionOpenTraceOnFailure && settings.sidebarRunsEnabled;
  const completed = await dispatchManagedRun({
    runsEnabled: settings.sidebarRunsEnabled,
    runInTerminal: () => {
      for (const batch of plan.batches?.length ? plan.batches : [plan]) {
        runInTerminal(target, title, batch.args);
      }
    },
    runManaged: async () => {
      // Focus only at launch. Blurring the editor again at completion cancels VS Code's queued CodeLens refresh.
      void focusCompanionFor(target);
      return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true },
        async (_progress, token) => deps.runner.run(target, {
          ...plan, targetId: target.id, cwd: target.cwd, configFile: target.configFile, env: target.env,
        }, token));
    },
    afterManaged: async () => {
      await deps.sidebar.refreshArtifacts(await currentTargets(deps));
    },
  });
  if (autoTrace) { await openCompletedRunTrace(target, completed); }
}

/** Freeze the effective controls once, including for multi-batch failed reruns. */
export function regularRunArguments(deps: CommandDeps, target: RunTarget, projects: string[],
  browser?: CompanionArgumentOptions['browser'], updateSnapshots?: boolean) {
  const settings = settingsFor(target);
  const snapshots = updateSnapshots ? true : settings.updateSnapshots;
  const version = deps.discovery.versionFor(target.id) ?? '';
  const extraOptions = target.runOptions;
  if (typeof snapshots === 'string' && snapshots !== 'config' && !customRunControl(extraOptions, 'updateSnapshots')
    && !supportsSnapshotUpdateModes(version)) {
    void vscode.window.showErrorMessage('Snapshot mode overrides require Playwright 1.50 or newer. Use Config or the Update Snapshots action.');
    return undefined;
  }
  if (settings.updateSourceMethod !== 'config' && !customRunControl(extraOptions, 'updateSourceMethod')
    && !supportsUpdateSourceMethod(version)) {
    void vscode.window.showErrorMessage('Update method overrides require Playwright 1.50 or newer. Use Config.');
    return undefined;
  }
  const options: CompanionArgumentOptions = {
    cwd: target.cwd, configFile: target.configFile, projects, browser, extraOptions,
    headed: settings.companionHeaded, workers: settings.companionWorkers,
    trace: settings.companionOpenTraceOnFailure && settings.sidebarRunsEnabled ? 'retain-on-failure' : undefined,
    updateSnapshots: snapshots, updateSourceMethod: settings.updateSourceMethod,
  };
  return (selection: RunSelection) => [...buildCompanionTestArguments(selection, options), ...extraOptions];
}

async function openCompletedRunTrace(target: RunTarget, run: CompanionRunSummary | undefined): Promise<void> {
  const trace = await completedRunTrace(run, async (file) => {
    try { return Boolean((await vscode.workspace.fs.stat(vscode.Uri.file(file))).type & vscode.FileType.File); }
    catch { return false; }
  });
  if (trace) { runInTerminal(target, 'Playwright Trace', ['show-trace', trace]); }
}

export function settingsFor(target: RunTarget): Settings {
  return new Settings(target.workspaceFolder.uri);
}

export async function focusCompanionFor(target: RunTarget): Promise<void> {
  if (settingsFor(target).sidebarAutoFocus) {
    await focusCompanionView();
  }
}

export async function focusCompanionView(): Promise<void> {
  await vscode.commands.executeCommand('workbench.view.extension.playwrightCodeLensRunner');
  await vscode.commands.executeCommand('playwrightCodeLensRunner.testsView.focus').then(undefined, () => undefined);
}

export function runInTerminal(target: RunTarget, name: string, args: string[]): void {
  const terminal = createCliTerminal(target, name, args);
  terminal.show(true);
}
