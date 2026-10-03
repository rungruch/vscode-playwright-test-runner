import * as path from 'path';
import * as vscode from 'vscode';
import { ArtifactService } from './artifactService';
import { CompanionCliRunner } from './companionRunner';
import { ArtifactRecord, CompanionFailure, CompanionRunSummary, CompanionTestItem, UiProfile } from './core/companionTypes';
import { ForcedBrowser, resolveBrowserPreference } from './core/inspectorBrowser';
import { dispatchManagedRun } from './core/managedRunDispatch';
import { EditorTestSelection, editorSelectionsForFile } from './core/editorSelections';
import {
  buildChangedUiArguments,
  buildCompanionTestArguments,
  buildDebugArguments,
  buildFlakeLabArguments,
  buildLastFailedUiArguments,
  buildTagArguments,
  buildUiArguments,
  fullTitleFilter,
  UiArgumentOptions,
} from './core/runArguments';
import { cliSelectionForEditor } from './core/selectionArguments';
import { prepareSelection } from './core/selectionPreparation';
import { legacyTitle } from './core/testIdentity';
import { groupFailedReruns } from './core/failedReruns';
import { createCliTerminal } from './terminal';
import { quoteForTerminal } from './core/terminalQuote';
import { supportsFailOnFlakyTests, supportsSnapshotUpdateModes } from './core/version';
import { DiscoveryService } from './discoveryService';
import { probeCliVersion } from './executor';
import { InteractiveSessionManager } from './interactiveSessions';
import { OfficialPlaywrightBridge } from './officialPlaywrightBridge';
import { ProjectPicker } from './projectPicker';
import { ReportSessionManager } from './reportSession';
import { RunTarget, targetLabel } from './runTarget';
import { Settings } from './settings';
import { PlaywrightSidebar } from './sidebar';
import { installBrowsers, installPlaywright } from './installer';
import { ExplorerElement, PlaywrightTestExplorer } from './testExplorer';

export interface CommandDeps {
  context: vscode.ExtensionContext;
  discovery: DiscoveryService;
  bridge: OfficialPlaywrightBridge;
  projects: ProjectPicker;
  runner: CompanionCliRunner;
  artifacts: ArtifactService;
  sessions: InteractiveSessionManager;
  reportSession: ReportSessionManager;
  sidebar: PlaywrightSidebar;
  explorer: PlaywrightTestExplorer;
}

export function registerCommands(deps: CommandDeps): void {
  const { context } = deps;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const register = (id: string, handler: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));

  register('playwrightCodeLensRunner.refreshTests', async () => {
    await Promise.all([deps.bridge.refresh(), deps.discovery.refreshAll()]);
  });
  register('playwrightCodeLensRunner.openTestExplorer', () => vscode.commands.executeCommand('playwrightCodeLensRunner.testsView.focus'));
  register('playwrightCodeLensRunner.refreshTestExplorer', () => deps.explorer.refresh());
  register('playwrightCodeLensRunner.retryExplorerDiscovery', (element?: ExplorerElement) => (
    element && 'targetId' in element ? deps.explorer.refresh(element.targetId) : undefined
  ));
  register('playwrightCodeLensRunner.explorerDiscoveryDetails', (element?: ExplorerElement) => {
    if (element && 'targetId' in element) {
      deps.discovery.showDiagnostics(element.targetId);
    }
  });
  register('playwrightCodeLensRunner.openExplorerItem', (element?: ExplorerElement) => openExplorerItem(element));
  register('playwrightCodeLensRunner.showExplorerOutput', (element?: ExplorerElement) => deps.explorer.showResultOutput(element));
  register('playwrightCodeLensRunner.runExplorerItem', (element?: ExplorerElement) => executeExplorerItem(deps, element, 'run'));
  register('playwrightCodeLensRunner.runExplorerDeclaration', (element?: ExplorerElement) => executeExplorerItem(deps, element, 'run'));
  register('playwrightCodeLensRunner.debugExplorerItem', (element?: ExplorerElement) => executeExplorerItem(deps, element, 'debug'));
  register('playwrightCodeLensRunner.debugExplorerDeclaration', (element?: ExplorerElement) => executeExplorerItem(deps, element, 'debug'));
  register('playwrightCodeLensRunner.configureProjects', () => deps.projects.configure());
  register('playwrightCodeLensRunner.openOfficialSettings', () => deps.bridge.openOfficialSettings());
  register('playwrightCodeLensRunner.rerunLast', () => deps.bridge.rerunLast());

  register('playwrightCodeLensRunner.runTest', (selection?: EditorTestSelection) => runCommand(deps, selection, 'test'));
  register('playwrightCodeLensRunner.debugTest', (selection?: EditorTestSelection) => delegatedTestCommand(deps, selection, 'debug'));
  register('playwrightCodeLensRunner.runFile', (arg?: EditorTestSelection | vscode.Uri) => runCommand(deps, arg, 'file'));
  register('playwrightCodeLensRunner.debugFile', (arg?: EditorTestSelection | vscode.Uri) => delegatedFileCommand(deps, arg, 'debug'));
  register('playwrightCodeLensRunner.inspectTest', (arg?: EditorTestSelection | vscode.Uri) => interactiveCliCommand(deps, arg, 'debug'));
  register('playwrightCodeLensRunner.openUi', (arg?: EditorTestSelection | vscode.Uri) => interactiveCliCommand(deps, arg, 'ui'));
  register('playwrightCodeLensRunner.more', (selection?: EditorTestSelection) => moreCommand(deps, selection));
  register('playwrightCodeLensRunner.pickCase', (selection?: EditorTestSelection) => pickCaseCommand(deps, selection));
  register('playwrightCodeLensRunner.showDiscoveryDetails', (selection?: EditorTestSelection) => showDiscoveryDetailsCommand(deps, selection));
  register('playwrightCodeLensRunner.retryDiscovery', (selection?: EditorTestSelection) => retryDiscoveryCommand(deps, selection));
  register('playwrightCodeLensRunner.selectConfig', (selection?: EditorTestSelection) => selectConfigCommand(deps, selection));

  register('playwrightCodeLensRunner.flakeLab', (selection?: EditorTestSelection | vscode.Uri) => flakeLabCommand(deps, selection));
  register('playwrightCodeLensRunner.flakeLabWithSize', (selection?: EditorTestSelection | vscode.Uri) => flakeLabWithSizeCommand(deps, selection));
  register('playwrightCodeLensRunner.runCompanion', (selection?: EditorTestSelection | vscode.Uri) => companionRunCommand(deps, selection));
  register('playwrightCodeLensRunner.updateSnapshots', (arg?: unknown) => companionRunCommand(deps, arg, { updateSnapshots: true }));
  register('playwrightCodeLensRunner.install', (arg?: vscode.WorkspaceFolder | vscode.Uri) => installPlaywright(arg));
  register('playwrightCodeLensRunner.installBrowsers', (arg?: vscode.WorkspaceFolder | vscode.Uri) => installBrowsers(arg));
  register('playwrightCodeLensRunner.cancelCompanionRun', (arg?: unknown) => cancelCompanionRunCommand(deps, arg));
  register('playwrightCodeLensRunner.clearRuns', () => clearRunsCommand(deps));
  register('playwrightCodeLensRunner.runSingleCompanionTest', (arg?: unknown) => runSingleCompanionTestCommand(deps, arg));
  register('playwrightCodeLensRunner.flakeSingleCompanionTest', (arg?: unknown) => flakeSingleCompanionTestCommand(deps, arg));
  register('playwrightCodeLensRunner.openChangedUi', (selection?: EditorTestSelection) => changedUiCommand(deps, selection));
  register('playwrightCodeLensRunner.openLastFailedUi', (selection?: EditorTestSelection) => lastFailedUiCommand(deps, selection));
  register('playwrightCodeLensRunner.tagActions', (selection?: EditorTestSelection) => tagActionsCommand(deps, selection));
  register('playwrightCodeLensRunner.openRunsView', () => deps.explorer.showHistory());
  register('playwrightCodeLensRunner.rerunFailedCli', (arg?: unknown) => rerunFailedCommand(deps, arg));
  register('playwrightCodeLensRunner.openArtifactCenter', () => artifactCenterCommand(deps));
  register('playwrightCodeLensRunner.openLatestReport', () => openLatestReportCommand(deps));
  register('playwrightCodeLensRunner.openLatestTrace', () => openLatestTraceCommand(deps));
  register('playwrightCodeLensRunner.mergeBlobReports', () => mergeBlobReportsCommand(deps));
  register('playwrightCodeLensRunner.openUiProfile', (selection?: EditorTestSelection) => openUiProfileCommand(deps, selection));
  register('playwrightCodeLensRunner.openArtifact', (artifact: ArtifactRecord) => openArtifactCommand(deps, artifact));
  register('playwrightCodeLensRunner.revealArtifact', (artifact: ArtifactRecord) => revealArtifactCommand(artifact));
  register('playwrightCodeLensRunner.openFailure', (arg: CompanionFailure | ExplorerElement) => {
    if (!arg) { return; }
    const item = unwrapRunItem(arg) as CompanionFailure | { failure: CompanionFailure };
    return openFailureCommand('failure' in item ? item.failure : item);
  });
  register('playwrightCodeLensRunner.showCompanionOutput', (arg?: unknown) => deps.runner.showOutput(runIdFromArg(arg)));
  register('playwrightCodeLensRunner.openMicrosoftTesting', () => vscode.commands.executeCommand('workbench.view.extension.test'));

  register('playwrightCodeLensRunner.stopInteractiveSession', () => deps.sessions.stop());
  register('playwrightCodeLensRunner.stopReportServer', () => deps.reportSession.stop());
  register('playwrightCodeLensRunner.restartReportServer', () => restartReportServerCommand(deps));
  register('playwrightCodeLensRunner.showReport', () => showReportCommand(deps));
  register('playwrightCodeLensRunner.showTrace', (uri?: vscode.Uri) => showTraceCommand(deps, uri));
  register('playwrightCodeLensRunner.recordTest', (uri?: vscode.Uri) => recordTestCommand(deps, uri));
}

async function openExplorerItem(element: ExplorerElement | undefined): Promise<void> {
  if (!element || !('selection' in element) || !element.selection) {
    return;
  }
  const selection = element.selection;
  const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(selection.uri));
  const position = document.validatePosition(new vscode.Position(selection.position.line, selection.position.character));
  await vscode.window.showTextDocument(document, { preview: true, selection: new vscode.Range(position, position) });
}

async function executeExplorerItem(
  deps: CommandDeps, element: ExplorerElement | undefined, mode: 'run' | 'debug',
): Promise<void> {
  const requested = element && deps.explorer.selectionFor(element);
  if (!requested) {
    void vscode.window.showInformationMessage('This test inventory changed or is unavailable. Refresh Test Explorer and choose the current action.');
    return;
  }
  try {
    const prepared = await prepareCompanionSelection(deps, requested);
    if (!prepared || !selectionStillCurrent(deps, prepared.target, prepared.selection)) {
      return;
    }
    const selection = prepared.selection;
    if (mode === 'run') {
      await runCommand(deps, selection, selection.kind === 'file' ? 'file' : 'test');
    } else if (selection.kind === 'file') {
      await delegatedFileCommand(deps, selection, 'debug');
    } else {
      await delegatedTestCommand(deps, selection, 'debug');
    }
  } catch (error) {
    void vscode.window.showErrorMessage(`Could not prepare the selected Playwright test: ${errorMessage(error)}`);
  }
}

/** Dispatch normal runs using the selected file's current backend setting. */
async function runCommand(
  deps: CommandDeps,
  arg: EditorTestSelection | vscode.Uri | undefined,
  scope: 'file' | 'test',
): Promise<void> {
  const uri = isEditorSelection(arg) ? vscode.Uri.file(arg.file)
    : isUri(arg) ? arg : vscode.window.activeTextEditor?.document.uri;
  if (new Settings(uri).runBackend === 'official') {
    if (scope === 'file') {
      await delegatedFileCommand(deps, arg, 'run');
    } else {
      await delegatedTestCommand(deps, isEditorSelection(arg) ? arg : undefined, 'run');
    }
    return;
  }
  if (scope === 'file') {
    const selection: EditorTestSelection | vscode.Uri | undefined = isEditorSelection(arg)
      ? { ...arg, kind: 'file', position: { line: 0, character: 0 },
        fullTitle: undefined, titlePath: undefined, titlePaths: undefined }
      : uri;
    await companionRunCommand(deps, selection);
  } else {
    await companionRunCommand(deps, arg);
  }
}

async function delegatedTestCommand(
  deps: CommandDeps,
  selection: EditorTestSelection | undefined,
  mode: 'run' | 'debug',
): Promise<void> {
  if (isEditorSelection(selection)) {
    await deps.bridge.run(selection, mode);
    await focusNativeResults(selection.file);
    return;
  }
  await deps.bridge.runAtActiveCursor(mode);
  await focusNativeResults(vscode.window.activeTextEditor?.document.uri.fsPath);
}

async function delegatedFileCommand(
  deps: CommandDeps,
  arg: EditorTestSelection | vscode.Uri | undefined,
  mode: 'run' | 'debug',
): Promise<void> {
  if (isEditorSelection(arg)) {
    await deps.bridge.run({ ...arg, kind: 'file', position: { line: 0, character: 0 }, fullTitle: undefined }, mode);
    scheduleNativeFocus(arg.file);
    return;
  }
  const uri = isUri(arg) ? arg : vscode.window.activeTextEditor?.document.uri;
  if (!uri) {
    void vscode.window.showInformationMessage('Open a Playwright test file first.');
    return;
  }
  await deps.bridge.runUri(uri, mode);
  scheduleNativeFocus(uri.fsPath);
}

async function interactiveCliCommand(
  deps: CommandDeps,
  arg: EditorTestSelection | vscode.Uri | undefined,
  mode: 'debug' | 'ui',
): Promise<void> {
  let selection = isEditorSelection(arg)
    ? arg
    : isUri(arg)
      ? await fileSelectionForUri(deps, arg)
      : await selectionAtCursor(deps);
  if (!selection) {
    void vscode.window.showInformationMessage('No Playwright test found at the current position.');
    return;
  }

  const prepared = await prepareCompanionSelection(deps, selection);
  if (!prepared) {
    return;
  }
  const { target } = prepared;
  selection = prepared.selection;
  let projects = await deps.projects.getProjects(target);
  let browser: ForcedBrowser | undefined;
  if (mode === 'debug') {
    const preference = new Settings(vscode.Uri.file(selection.file)).inspectorBrowser;
    const knownProjects = deps.discovery.knownProjects(target.id);
    const resolved = resolveBrowserPreference(preference, projects, knownProjects);
    if (resolved.error) {
      void vscode.window.showErrorMessage(
        `${resolved.error} Choose "config" in playwrightCodeLensRunner.inspector.browser or add the matching project.`,
      );
      return;
    }
    projects = resolved.projects;
    browser = resolved.browser;
  }
  const runSelection = cliSelectionForEditor(selection);
  const options = {
    browser,
    configFile: target.configFile,
    cwd: target.cwd,
    projects,
    extraOptions: target.runOptions,
  };
  const profile = mode === 'ui' ? await defaultUiProfile(target) : undefined;
  const args = mode === 'debug'
    ? buildDebugArguments(runSelection, options)
    : buildUiArguments(runSelection, { ...options, ...profileArguments(profile) });
  const label = mode === 'debug' ? 'Playwright Inspector' : 'Playwright UI';
  if (mode === 'ui' && profile && !(await confirmRemoteProfile(profile))) {
    return;
  }
  const sessionKey = mode === 'ui'
    ? `ui:${target.id}:${profile?.name ?? 'local'}`
    : `inspector:${target.id}`;
  if (!selectionStillCurrent(deps, target, selection)) {
    return;
  }
  deps.sessions.launch(target, sessionKey, `${label}: ${path.basename(selection.file)}`, args);
  await focusCompanionFor(target);
}

async function moreCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const resolved = selection ?? await selectionAtCursor(deps);
  if (!resolved) {
    void vscode.window.showInformationMessage('No Playwright selection found at the current position.');
    return;
  }
  const backend = new Settings(vscode.Uri.file(resolved.file)).runBackend;
  const choices = [
    { label: '$(play) Run', description: backend === 'companion' ? 'Companion CLI · normal run' : 'Microsoft Testing', action: 'run' as const },
    { label: '$(debug) Debug', description: 'Microsoft Testing', action: 'debug' as const },
    ...(resolved.kind === 'file' ? [] : [{ label: '$(eye) Inspect', description: 'Companion CLI', action: 'inspect' as const }]),
    { label: '$(browser) Playwright UI', description: 'Companion CLI', action: 'ui' as const },
    { label: '$(beaker) Flake Lab', description: 'Companion CLI · repeat selected scope', action: 'flake' as const },
    { label: '$(beaker) Flake Lab with Size…', description: 'Companion CLI · select repetition preset', action: 'flakeWithSize' as const },
    { label: '$(git-compare) Open Changed Tests in Playwright UI', description: 'Companion CLI', action: 'changed' as const },
    { label: '$(history) Open Last Failed Tests in Playwright UI', description: 'Companion CLI', action: 'lastFailed' as const },
    { label: '$(tag) Tag actions…', description: 'Companion CLI', action: 'tags' as const },
    { label: '$(remote) Open UI profile…', description: 'Companion CLI', action: 'profile' as const },
    { label: '$(camera) Update Snapshots', description: 'Companion CLI · --update-snapshots', action: 'updateSnapshots' as const },
    { label: '$(archive) Open Artifact Center', description: 'Companion sidebar', action: 'artifacts' as const },
    ...(resolved.kind === 'test' && (resolved.titlePaths?.length ?? 0) > 1
      ? [{ label: `Cases (${resolved.titlePaths?.length ?? 0})…`, action: 'case' as const }]
      : []),
    ...(resolved.kind === 'file' ? [{ label: '$(settings-gear) Select CLI Config', action: 'config' as const }] : []),
  ];
  const picked = await vscode.window.showQuickPick(choices, { title: 'Playwright actions' });
  if (!picked) {
    return;
  }
  if (picked.action === 'run') {
    await runCommand(deps, resolved, resolved.kind === 'file' ? 'file' : 'test');
  } else if (picked.action === 'debug') {
    await delegatedTestCommand(deps, resolved, 'debug');
  } else if (picked.action === 'inspect') {
    await interactiveCliCommand(deps, resolved, 'debug');
  } else if (picked.action === 'ui') {
    await interactiveCliCommand(deps, resolved, 'ui');
  } else if (picked.action === 'updateSnapshots') {
    await companionRunCommand(deps, resolved, { updateSnapshots: true });
  } else if (picked.action === 'flake') {
    await flakeLabCommand(deps, resolved);
  } else if (picked.action === 'flakeWithSize') {
    await flakeLabWithSizeCommand(deps, resolved);
  } else if (picked.action === 'changed') {
    await changedUiCommand(deps, resolved);
  } else if (picked.action === 'lastFailed') {
    await lastFailedUiCommand(deps, resolved);
  } else if (picked.action === 'tags') {
    await tagActionsCommand(deps, resolved);
  } else if (picked.action === 'profile') {
    await openUiProfileCommand(deps, resolved);
  } else if (picked.action === 'artifacts') {
    await artifactCenterCommand(deps);
  } else if (picked.action === 'case') {
    await pickCaseCommand(deps, resolved);
  } else {
    await selectConfigCommand(deps, resolved);
  }
}

async function pickCaseCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const resolved = selection ?? await selectionAtCursor(deps);
  if (!resolved || resolved.kind !== 'test' || (resolved.titlePaths?.length ?? 0) <= 1) {
    void vscode.window.showInformationMessage('This selection has no generated cases to choose from.');
    return;
  }
  const exact = await chooseExactCase(resolved);
  if (!exact) {
    return;
  }
  const action = await vscode.window.showQuickPick(
    [
      { label: '$(eye) Inspect exact case', mode: 'debug' as const },
      { label: '$(browser) Open exact case in Playwright UI', mode: 'ui' as const },
    ],
    { title: 'Run selected generated case with' },
  );
  if (action) {
    await interactiveCliCommand(deps, exact, action.mode);
  }
}

async function chooseExactCase(selection: EditorTestSelection): Promise<EditorTestSelection | undefined> {
  const cases = selection.titlePaths ?? [];
  const picked = await vscode.window.showQuickPick(
    cases.map((titlePath, index) => ({
      label: titlePath.join(' › '),
      description: `Case ${index + 1} of ${cases.length}`,
      titlePath,
    })),
    {
      title: `Select an exact generated case (${cases.length})`,
      matchOnDescription: true,
    },
  );
  if (!picked) {
    return undefined;
  }
  return {
    ...selection,
    fullTitle: picked.titlePath.join(' '),
    titlePath: picked.titlePath,
    titlePaths: [picked.titlePath],
  };
}

async function retryDiscoveryCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Retry discovery for which Playwright CLI config?');
  if (!scope) {
    return;
  }
  const { target, file } = scope;
  try {
    const model = file
      ? await deps.discovery.discoverForFile(target, file, undefined, true)
      : await deps.discovery.discover(target, undefined, true);
    if (model) {
      void vscode.window.showInformationMessage(`Playwright discovery refreshed for ${targetLabel(target)}.`);
      return;
    }
    void vscode.window.showErrorMessage(
      deps.discovery.errorFor(target.id, file) ?? `Playwright discovery produced no tests for ${targetLabel(target)}.`,
    );
  } catch (error) {
    void vscode.window.showErrorMessage(`Playwright discovery failed: ${errorMessage(error)}`);
  }
}

async function showDiscoveryDetailsCommand(
  deps: CommandDeps,
  selection: EditorTestSelection | undefined,
): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Show discovery details for which Playwright CLI config?');
  if (!scope) {
    return;
  }
  const { target, file } = scope;
  deps.discovery.showDiagnostics(target.id, file);
  if (!deps.discovery.diagnosticsFor(target.id, file)) {
    void vscode.window.showInformationMessage(`No discovery attempt has been recorded for ${targetLabel(target)} yet.`);
  }
}

async function selectConfigCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const uri = selection ? vscode.Uri.parse(selection.uri) : vscode.window.activeTextEditor?.document.uri;
  if (!uri) {
    void vscode.window.showInformationMessage('Open a Playwright test file first.');
    return;
  }
  await deps.discovery.selectTargetForFile(uri.fsPath);
}

interface FlakeLabCommandOptions {
  size?: string;
  repeatEach?: number;
}

async function flakeLabCommand(
  deps: CommandDeps,
  arg: EditorTestSelection | vscode.Uri | undefined,
  options?: FlakeLabCommandOptions,
): Promise<void> {
  let selection = isEditorSelection(arg)
    ? arg
    : isUri(arg)
      ? await fileSelectionForUri(deps, arg)
      : await selectionAtCursor(deps);
  if (!selection) {
    void vscode.window.showInformationMessage('Open a Playwright test file first.');
    return;
  }
  const prepared = await prepareCompanionSelection(deps, selection);
  if (!prepared) {
    return;
  }
  const { target } = prepared;
  selection = prepared.selection;
  const settings = settingsFor(target);
  if (settings.flakeLabFailOnFlakyTests) {
    const cachedVersion = deps.discovery.versionFor(target.id);
    const version = cachedVersion ? { output: cachedVersion, ok: true } : await probeCliVersion(target.cli, target.cwd, target.env);
    if (!version.ok || !supportsFailOnFlakyTests(version.output)) {
      void vscode.window.showErrorMessage(
        'Flake Lab needs Playwright Test 1.52 or newer when failOnFlakyTests is enabled. Disable playwrightCodeLensRunner.flakeLab.failOnFlakyTests to run the compatible subset.',
      );
      return;
    }
  }
  let projects = await deps.projects.getProjects(target);
  let browser: ForcedBrowser | undefined;
  if (settings.flakeLabBrowser !== 'config') {
    const resolved = resolveBrowserPreference(settings.flakeLabBrowser, projects, deps.discovery.knownProjects(target.id));
    if (resolved.error) {
      void vscode.window.showErrorMessage(
        `${resolved.error} Choose "config" in playwrightCodeLensRunner.flakeLab.browser or add the matching project.`,
      );
      return;
    }
    projects = resolved.projects;
    browser = resolved.browser;
  }
  const repeatEach = options?.repeatEach ?? settings.resolvedFlakeLabRepeatEach(options?.size);
  const initialTests = await initialTestsForSelection(deps, target, selection);
  const selectedCount = initialTests
    ? initialTests.filter((t) => t.status === 'pending').length
    : (selection.kind === 'test' ? 1 : 0);
  if (settings.flakeLabMaxScopeTests > 0 && selectedCount > settings.flakeLabMaxScopeTests) {
    const confirm = await vscode.window.showWarningMessage(
      `Flake Lab scope contains ${selectedCount} tests (${selectedCount * repeatEach} total test iterations with repeatEach=${repeatEach}). Do you want to continue?`,
      { modal: true },
      'Run Flake Lab',
    );
    if (confirm !== 'Run Flake Lab') {
      return;
    }
  }
  const runSelection = cliSelectionForEditor(selection);
  const args = buildFlakeLabArguments(runSelection, {
    configFile: target.configFile,
    cwd: target.cwd,
    projects,
    browser,
    extraOptions: target.runOptions,
    repeatEach,
    workers: settings.flakeLabWorkers,
    retries: settings.flakeLabRetries,
    trace: settings.flakeLabTrace,
    failOnFlakyTests: settings.flakeLabFailOnFlakyTests,
  });
  if (!selectionStillCurrent(deps, target, selection)) {
    return;
  }
  await dispatchManagedRun({
    runsEnabled: settings.sidebarRunsEnabled,
    runInTerminal: () => runInTerminal(target, `Playwright Flake Lab: ${path.basename(selection.file)}`, args),
    runManaged: async () => {
      void focusCompanionFor(target);
      return vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Playwright Flake Lab: ${path.basename(selection.file)}`,
          cancellable: true,
        },
        async (_progress, token) => deps.runner.run(target, {
          kind: 'flake-lab',
          targetId: target.id,
          cwd: target.cwd,
          configFile: target.configFile,
          args,
          env: target.env,
          selection: runSelection,
          projects,
          initialTests,
          repeatEach,
        }, token),
      );
    },
    afterManaged: async () => {
      await deps.sidebar.refreshArtifacts(await currentTargets(deps));
      await focusCompanionFor(target);
    },
  });
}

async function flakeLabWithSizeCommand(
  deps: CommandDeps,
  selection: EditorTestSelection | vscode.Uri | undefined,
): Promise<void> {
  const picked = await vscode.window.showQuickPick([
    { label: '$(zap) Quick', description: '3 repetitions', size: 'quick' as const },
    { label: '$(beaker) Standard', description: '10 repetitions', size: 'standard' as const },
    { label: '$(flame) Deep Stress Test', description: '25 repetitions', size: 'deep' as const },
    { label: '$(edit) Custom repetitions…', description: 'Specify exact repeat count', size: 'custom' as const },
  ], { title: 'Select Flake Lab Size' });
  if (!picked) {
    return;
  }
  let repeatEach: number | undefined;
  if (picked.size === 'custom') {
    const input = await vscode.window.showInputBox({
      title: 'Custom Flake Lab Repetitions',
      prompt: 'Enter number of repetitions (e.g. 5, 20, 50)',
      validateInput: (val) => {
        const num = Number(val);
        return Number.isInteger(num) && num > 0 ? undefined : 'Enter a positive integer';
      },
    });
    if (!input) {
      return;
    }
    repeatEach = Number(input);
  }
  await flakeLabCommand(deps, selection, { size: picked.size, repeatEach });
}

function unwrapRunItem(arg: unknown): unknown {
  return arg && typeof arg === 'object' && 'runElement' in arg ? arg.runElement : arg;
}

function runIdFromArg(arg: unknown): string | undefined {
  arg = unwrapRunItem(arg);
  if (typeof arg === 'string') {
    return arg;
  }
  if (arg && typeof arg === 'object' && 'run' in arg && arg.run && typeof arg.run === 'object'
    && 'id' in arg.run && typeof arg.run.id === 'string') {
    return arg.run.id;
  }
  return undefined;
}

function cancelCompanionRunCommand(deps: CommandDeps, arg?: unknown): void {
  deps.runner.cancel(runIdFromArg(arg));
}

async function clearRunsCommand(deps: CommandDeps): Promise<void> {
  await deps.runner.clearRuns();
  deps.sidebar.refreshRuns();
}

async function runSingleCompanionTestCommand(deps: CommandDeps, arg?: unknown): Promise<void> {
  const selection = testSelectionFromTreeArg(arg);
  if (selection) {
    await companionRunCommand(deps, selection);
  }
}

async function flakeSingleCompanionTestCommand(deps: CommandDeps, arg?: unknown): Promise<void> {
  const selection = testSelectionFromTreeArg(arg);
  if (selection) {
    await flakeLabCommand(deps, selection);
  }
}

function testSelectionFromTreeArg(arg: unknown): EditorTestSelection | undefined {
  arg = unwrapRunItem(arg);
  if (!arg || typeof arg !== 'object') {
    return undefined;
  }
  if ('test' in arg) {
    const test = (arg as { test?: CompanionTestItem }).test;
    if (test?.file) {
      return {
        kind: 'test',
        targetId: 'targetId' in arg && typeof arg.targetId === 'string' ? arg.targetId : '',
        uri: vscode.Uri.file(test.file).toString(),
        file: test.file,
        fullTitle: test.title,
        position: { line: Math.max(0, (test.line ?? 1) - 1), character: Math.max(0, (test.column ?? 1) - 1) },
        titlePath: test.titlePath ?? test.title.split(' › '),
        titlePaths: [test.titlePath ?? test.title.split(' › ')],
      };
    }
  }
  return undefined;
}

async function companionRunCommand(
  deps: CommandDeps,
  arg: EditorTestSelection | vscode.Uri | unknown,
  options?: { updateSnapshots?: boolean },
): Promise<void> {
  const fromExplorer = arg && typeof arg === 'object' && !('position' in arg)
    ? deps.explorer.selectionFor(arg as ExplorerElement)
    : undefined;
  let selection = isEditorSelection(arg)
    ? arg
    : isUri(arg)
      ? await fileSelectionForUri(deps, arg)
      : fromExplorer ?? testSelectionFromTreeArg(arg) ?? await selectionAtCursor(deps);
  if (!selection) {
    void vscode.window.showInformationMessage('Open a Playwright test file first.');
    return;
  }
  const prepared = await prepareCompanionSelection(deps, selection);
  if (!prepared) {
    return;
  }
  const { target } = prepared;
  selection = prepared.selection;
  const settings = settingsFor(target);
  let projects = await deps.projects.getProjects(target);
  let browser: ForcedBrowser | undefined;
  if (settings.companionBrowser !== 'config') {
    const resolved = resolveBrowserPreference(settings.companionBrowser, projects, deps.discovery.knownProjects(target.id));
    if (resolved.error) {
      void vscode.window.showErrorMessage(
        `${resolved.error} Choose "config" in playwrightCodeLensRunner.companion.browser or add the matching project.`,
      );
      return;
    }
    projects = resolved.projects;
    browser = resolved.browser;
  }
  const runSelection = cliSelectionForEditor(selection);
  const settingUpdateSnapshots = vscode.workspace
    .getConfiguration('playwrightCodeLensRunner')
    .get<'config' | 'all' | 'changed' | 'missing' | 'none'>('updateSnapshots', 'config');
  const updateSnapshots = options?.updateSnapshots
    ? true
    : settingUpdateSnapshots;
  if (typeof updateSnapshots === 'string' && updateSnapshots !== 'config'
    && !supportsSnapshotUpdateModes(deps.discovery.versionFor(target.id) ?? '')) {
    void vscode.window.showErrorMessage('Snapshot mode overrides require Playwright 1.50 or newer. Use the "config" setting with updateSnapshots in your Playwright config, or use the Update Snapshots action.');
    return;
  }

  const args = [
    ...buildCompanionTestArguments(runSelection, {
      configFile: target.configFile,
      cwd: target.cwd,
      projects,
      browser,
      updateSnapshots,
    }),
    ...target.runOptions,
  ];
  const initialTests = await initialTestsForSelection(deps, target, selection);
  if (!selectionStillCurrent(deps, target, selection)) {
    return;
  }
  await dispatchManagedRun({
    runsEnabled: settingsFor(target).sidebarRunsEnabled,
    runInTerminal: () => runInTerminal(target, `Playwright Companion Run: ${path.basename(selection.file)}`, args),
    runManaged: async () => {
      void focusCompanionFor(target);
      return vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Playwright Companion Run: ${path.basename(selection.file)}`,
          cancellable: true,
        },
        async (_progress, token) => deps.runner.run(target, {
          kind: 'companion-run',
          targetId: target.id,
          cwd: target.cwd,
          configFile: target.configFile,
          args,
          env: target.env,
          selection: runSelection,
          projects,
          initialTests,
        }, token),
      );
    },
    afterManaged: async () => {
      await deps.sidebar.refreshArtifacts(await currentTargets(deps));
      await focusCompanionFor(target);
    },
  });
}

async function changedUiCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Open changed tests for which Playwright CLI config?');
  if (!scope) {
    return;
  }
  const ref = await pickChangedRef();
  if (ref === null) {
    return;
  }
  await launchTargetUi(deps, scope.target, 'changed', (options) => buildChangedUiArguments(options, ref ?? undefined));
}

async function lastFailedUiCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Open last failed tests for which Playwright CLI config?');
  if (!scope) {
    return;
  }
  await launchTargetUi(deps, scope.target, 'last-failed', buildLastFailedUiArguments);
}

async function tagActionsCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Choose a Playwright config for tag actions');
  if (!scope) {
    return;
  }
  const model = deps.discovery.cachedModel(scope.target.id) ?? await deps.discovery.discover(scope.target);
  const tags = model ? discoveredTags(model) : [];
  if (tags.length === 0) {
    void vscode.window.showInformationMessage('No Playwright tags were discovered for this config.');
    return;
  }
  const picked = await vscode.window.showQuickPick(tags.map((tag) => ({ label: tag })), {
    title: `Choose a Playwright tag (${targetLabel(scope.target)})`,
  });
  if (!picked || !isValidTag(picked.label)) {
    return;
  }
  const action = await vscode.window.showQuickPick([
    { label: '$(browser) Open UI for tag', action: 'ui' as const },
    { label: '$(eye) Inspect tag', action: 'debug' as const },
    { label: '$(copy) Copy UI command', action: 'copy-ui' as const },
    { label: '$(copy) Copy Inspector command', action: 'copy-debug' as const },
  ], { title: `Playwright actions for ${picked.label}` });
  if (!action) {
    return;
  }
  const target = scope.target;
  const projects = await deps.projects.getProjects(target);
  if (action.action === 'ui' || action.action === 'copy-ui') {
    const profile = await defaultUiProfile(target);
    const args = buildTagArguments('ui', picked.label, {
      configFile: target.configFile,
      cwd: target.cwd,
      projects,
      extraOptions: target.runOptions,
      ...profileArguments(profile),
    });
    if (action.action === 'copy-ui') {
      await copyTerminalCommand(target, args, `Playwright UI command for ${picked.label}`);
      return;
    }
    if (profile && !(await confirmRemoteProfile(profile))) {
      return;
    }
    deps.sessions.launch(target, `ui:${target.id}:${profile?.name ?? 'local'}`, `Playwright UI: ${picked.label}`, args);
    await focusCompanionFor(target);
    return;
  }
  const args = buildTagArguments('debug', picked.label, {
    configFile: target.configFile,
    cwd: target.cwd,
    projects,
    extraOptions: target.runOptions,
  });
  if (action.action === 'copy-debug') {
    await copyTerminalCommand(target, args, `Playwright Inspector command for ${picked.label}`);
    return;
  }
  deps.sessions.launch(target, `inspector:${target.id}`, `Playwright Inspector: ${picked.label}`, args);
  await focusCompanionFor(target);
}

async function openUiProfileCommand(deps: CommandDeps, selection: EditorTestSelection | undefined): Promise<void> {
  const scope = await targetScopeForCommand(deps, selection, 'Open a UI profile for which Playwright CLI config?');
  if (!scope) {
    return;
  }
  const profile = await pickUiProfile(scope.target);
  if (profile === null) {
    return;
  }
  if (profile && !(await confirmRemoteProfile(profile))) {
    return;
  }
  const projects = await deps.projects.getProjects(scope.target);
  const args = buildUiArguments({ files: [], titleFilters: [] }, {
    configFile: scope.target.configFile,
    cwd: scope.target.cwd,
    projects,
    extraOptions: scope.target.runOptions,
    ...profileArguments(profile ?? undefined),
  });
  deps.sessions.launch(
    scope.target,
    `ui:${scope.target.id}:${profile?.name ?? 'local'}`,
    `Playwright UI${profile ? `: ${profile.name}` : ''}`,
    args,
  );
  await focusCompanionFor(scope.target);
}

async function rerunFailedCommand(deps: CommandDeps, arg?: unknown): Promise<void> {
  const id = runIdFromArg(arg);
  const latest = id ? deps.runner.runs.find((run) => run.id === id) : deps.runner.latestRun;
  if (!latest || latest.failures.length === 0) {
    void vscode.window.showInformationMessage('No failed companion CLI tests are available to rerun.');
    return;
  }
  const target = await targetById(deps, latest.targetId);
  if (!target) {
    void vscode.window.showErrorMessage('The Playwright config for the last companion run is no longer available.');
    return;
  }
  const selectedFiles = failedSelection(latest).files;
  const savedFiles: string[] = [];
  for (const file of selectedFiles) {
    const document = vscode.workspace.textDocuments.find((document) => document.uri.fsPath === file);
    if (document?.isDirty) {
      if (!(await document.save())) {
        void vscode.window.showInformationMessage('Save the selected failed test files before rerunning.');
        return;
      }
      savedFiles.push(file);
    }
  }
  await deps.discovery.refreshSavedFiles(savedFiles);
  const verifiedFailures: CompanionFailure[] = [];
  const preparedSelections: EditorTestSelection[] = [];
  const rerunDeclarations: EditorTestSelection[] = [];
  const indexedFiles = new Set<string>();
  let missing = 0;
  const unique = new Map(latest.failures.map((failure) => [JSON.stringify([failure.file, failure.line, failure.column, failure.titlePath ?? failure.title]), failure]));
  for (const failure of unique.values()) {
    if (!failure.file) {
      verifiedFailures.push(failure);
      continue;
    }
    try {
      await vscode.workspace.fs.stat(vscode.Uri.file(failure.file));
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        missing++;
        continue;
      }
      void vscode.window.showErrorMessage(`Could not read failed test file: ${String(error)}`);
      return;
    }
    const titlePath = failure.titlePath ?? legacyTitle(failure.title).split(' › ');
    const requested: EditorTestSelection = {
      kind: 'test', targetId: target.id, file: failure.file, uri: vscode.Uri.file(failure.file).toString(),
      position: { line: Math.max(0, (failure.line ?? 1) - 1), character: Math.max(0, (failure.column ?? 1) - 1) },
      titlePath, titlePaths: [titlePath],
    };
    const prepared = await prepareSelection(requested, {
      openDocument: () => vscode.workspace.openTextDocument(vscode.Uri.parse(requested.uri)),
      afterSave: () => deps.discovery.refreshSavedFiles([requested.file]),
      resolveTarget: async () => target,
      discover: async (target) => {
        const model = await deps.discovery.discoverForFile(target, requested.file);
        if (model && !indexedFiles.has(requested.file)) {
          indexedFiles.add(requested.file);
          rerunDeclarations.push(...editorSelectionsForFile(model, requested.file, requested.uri));
        }
        return model;
      },
      revision: (target) => deps.discovery.revisionFor(target.id),
    });
    if (prepared.error !== undefined) {
      if (prepared.reason === 'missing') {
        missing++;
        continue;
      }
      void vscode.window.showInformationMessage(prepared.error);
      return;
    }
    preparedSelections.push(prepared.selection);
    verifiedFailures.push({ ...failure, titlePath: prepared.selection.titlePath,
      line: prepared.selection.position.line + 1, column: prepared.selection.position.character + 1 });
  }
  if (verifiedFailures.length === 0) {
    void vscode.window.showInformationMessage('No previously failed tests remain available to rerun.');
    return;
  }
  if (missing > 0) {
    void vscode.window.showInformationMessage(`Skipped ${missing} previously failed test(s) whose file or declaration is no longer available.`);
  }
  const rootDir = deps.discovery.cachedModelForFile(target.id, verifiedFailures.find((failure) => failure.file)?.file ?? '')?.rootDir
    ?? deps.discovery.cachedModel(target.id)?.rootDir ?? target.configDir;
  const selection = failedSelection({ ...latest, failures: verifiedFailures }, rootDir);
  const projects = latest.projects.length > 0 ? latest.projects : await deps.projects.getProjects(target);
  const args = [
    ...buildCompanionTestArguments(selection, {
      configFile: target.configFile,
      cwd: target.cwd,
      projects,
    }),
    ...target.runOptions,
  ];
  const initialTests = verifiedFailures.map((f) => ({
    id: `${f.file ?? ''}:${f.line ?? 1}:${f.title}`,
    title: f.title,
    file: f.file,
    line: f.line,
    column: f.column,
    titlePath: f.titlePath,
    status: 'pending' as const,
  }));
  const { groups, ambiguous } = groupFailedReruns(verifiedFailures, rerunDeclarations);
  if (ambiguous) {
    void vscode.window.showInformationMessage(`Cannot isolate failed generated case "${ambiguous.title}": another case has the same flattened title and source location. Run the declaration or narrow its title in the test source.`);
    return;
  }
  const testForFailure = new Map(verifiedFailures.map((failure, index) => [failure, initialTests[index]]));
  const batches = groups.map((failures) => {
    const selection = failedSelection({ ...latest, failures }, rootDir);
    return { selection, args: [...buildCompanionTestArguments(selection, { configFile: target.configFile,
      cwd: target.cwd, projects }), ...target.runOptions],
      initialTests: failures.map(failure => testForFailure.get(failure)!) };
  });
  if (preparedSelections.some((selection) => !selectionStillCurrent(deps, target, selection))) {
    return;
  }
  await dispatchManagedRun({
    runsEnabled: settingsFor(target).sidebarRunsEnabled,
    runInTerminal: () => {
      for (const batch of batches) { runInTerminal(target, 'Playwright Rerun Failed', batch.args); }
    },
    runManaged: async () => {
      void focusCompanionFor(target);
      return vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Playwright: rerun failed companion tests',
          cancellable: true,
        },
        async (_progress, token) => deps.runner.run(target, {
          kind: 'rerun-failed',
          targetId: target.id,
          cwd: target.cwd,
          configFile: target.configFile,
          args,
          env: target.env,
          selection,
          projects,
          initialTests,
          batches,
        }, token),
      );
    },
    afterManaged: async () => {
      await deps.sidebar.refreshArtifacts(await currentTargets(deps));
      await focusCompanionFor(target);
    },
  });
}

async function artifactCenterCommand(deps: CommandDeps): Promise<void> {
  const targets = await currentTargets(deps);
  await deps.sidebar.refreshArtifacts(targets);
  await focusCompanionView();
}

async function openLatestReportCommand(deps: CommandDeps): Promise<void> {
  await artifactCenterCommand(deps);
  const report = deps.artifacts.latest('reportish');
  if (!report) {
    void vscode.window.showInformationMessage('No local Playwright HTML report or report ZIP was found.');
    return;
  }
  await openArtifactCommand(deps, report);
}

async function openLatestTraceCommand(deps: CommandDeps): Promise<void> {
  await artifactCenterCommand(deps);
  const trace = deps.artifacts.latest('trace');
  if (!trace) {
    void vscode.window.showInformationMessage('No local Playwright trace was found.');
    return;
  }
  await openArtifactCommand(deps, trace);
}

async function mergeBlobReportsCommand(deps: CommandDeps): Promise<void> {
  await artifactCenterCommand(deps);
  const blobs = deps.artifacts.artifacts.filter((record) => record.kind === 'blob-report');
  const blob = blobs.length === 1 ? blobs[0] : await pickArtifact(blobs, 'Choose blob report to merge');
  if (!blob) {
    if (blobs.length === 0) {
      void vscode.window.showInformationMessage('No local Playwright blob report ZIP was found.');
    }
    return;
  }
  const target = await targetForArtifact(deps, blob);
  if (!target) {
    return;
  }
  runInTerminal(target, 'Playwright Merge Reports', ['merge-reports', '--reporter', 'html', path.dirname(blob.path)]);
  await focusCompanionFor(target);
}

async function openArtifactCommand(deps: CommandDeps, artifact: ArtifactRecord): Promise<void> {
  const target = await targetForArtifact(deps, artifact);
  if (!target) {
    return;
  }
  if (artifact.kind === 'report' || artifact.kind === 'report-zip') {
    deps.reportSession.launch(target, artifact.path);
  } else if (artifact.kind === 'trace') {
    runInTerminal(target, 'Playwright Trace', ['show-trace', artifact.path]);
  } else {
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(artifact.path));
  }
  await focusCompanionFor(target);
}

async function restartReportServerCommand(deps: CommandDeps): Promise<void> {
  if (deps.reportSession.restart()) {
    return;
  }
  await openLatestReportCommand(deps);
}

async function revealArtifactCommand(artifact: ArtifactRecord): Promise<void> {
  await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(artifact.path));
}

async function openFailureCommand(failure: CompanionFailure): Promise<void> {
  if (!failure.file) {
    return;
  }
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(failure.file));
  const editor = await vscode.window.showTextDocument(document, { preview: false });
  const line = Math.max(0, (failure.line ?? 1) - 1);
  const position = new vscode.Position(line, 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
}

async function launchTargetUi(
  deps: CommandDeps,
  target: RunTarget,
  reason: string,
  build: (options: UiArgumentOptions) => string[],
): Promise<void> {
  const profile = await defaultUiProfile(target);
  if (profile && !(await confirmRemoteProfile(profile))) {
    return;
  }
  const projects = await deps.projects.getProjects(target);
  const args = build({
    configFile: target.configFile,
    cwd: target.cwd,
    projects,
    extraOptions: target.runOptions,
    ...profileArguments(profile),
  });
  deps.sessions.launch(
    target,
    `ui:${target.id}:${profile?.name ?? 'local'}`,
    `Playwright UI: ${reason}`,
    args,
  );
  await focusCompanionFor(target);
}

async function pickChangedRef(): Promise<string | null | undefined> {
  const picked = await vscode.window.showQuickPick([
    { label: 'Current uncommitted changes', ref: undefined },
    { label: 'Compare with a Git ref…', ref: null },
  ], { title: 'Playwright UI: changed tests' });
  if (!picked) {
    return null;
  }
  if (picked.ref !== null) {
    return undefined;
  }
  const ref = await vscode.window.showInputBox({
    title: 'Git ref for changed tests',
    prompt: 'For example: origin/main, main, or HEAD~1',
    validateInput: (value) => value.trim() ? undefined : 'Enter a Git ref.',
  });
  return ref?.trim() || null;
}

async function defaultUiProfile(target: RunTarget): Promise<UiProfile | undefined> {
  const settings = settingsFor(target);
  const requested = settings.uiDefaultProfile;
  if (!requested) {
    return undefined;
  }
  const profile = settings.uiProfiles.find((candidate) => candidate.name === requested);
  if (!profile) {
    void vscode.window.showWarningMessage(`The configured default Playwright UI profile "${requested}" is not valid.`);
  }
  return profile;
}

/** `null` means picker cancelled; undefined explicitly means local UI. */
async function pickUiProfile(target: RunTarget): Promise<UiProfile | undefined | null> {
  const profiles = settingsFor(target).uiProfiles;
  const picks: Array<{ label: string; description: string; profile?: UiProfile }> = [
    { label: 'Local UI', description: 'Bind to Playwright defaults (loopback)' },
    ...profiles.map((profile) => ({
      label: profile.name,
      description: `${profile.host}:${profile.port}`,
      profile,
    })),
  ];
  const picked = await vscode.window.showQuickPick(picks, { title: 'Choose a Playwright UI profile' });
  return picked ? picked.profile : null;
}

function profileArguments(profile: UiProfile | undefined): Pick<UiArgumentOptions, 'uiHost' | 'uiPort'> {
  return profile ? { uiHost: profile.host, uiPort: profile.port } : {};
}

async function confirmRemoteProfile(profile: UiProfile): Promise<boolean> {
  if (isLoopbackProfile(profile)) {
    return true;
  }
  const choice = await vscode.window.showWarningMessage(
    `Playwright UI will listen on ${profile.host}:${profile.port}, which can expose test data to your network.`,
    { modal: true },
    'Launch UI',
  );
  return choice === 'Launch UI';
}

function isLoopbackProfile(profile: UiProfile): boolean {
  const host = profile.host.toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || host === '127.0.0.1' || host.startsWith('127.');
}

function settingsFor(target: RunTarget): Settings {
  return new Settings(vscode.Uri.file(target.configFile ?? target.configDir));
}

function discoveredTags(model: import('./core/model').DiscoveredConfig): string[] {
  const tags = new Set<string>();
  const addTest = (test: { tags: string[] }) => {
    for (const tag of test.tags) {
      if (isValidTag(tag)) {
        tags.add(tag);
      }
    }
  };
  const visitSuite = (suite: import('./core/model').DiscoveredSuite) => {
    for (const test of suite.tests) {
      addTest(test);
    }
    for (const nested of suite.suites) {
      visitSuite(nested);
    }
  };
  for (const file of model.files) {
    for (const test of file.tests) {
      addTest(test);
    }
    for (const suite of file.suites) {
      visitSuite(suite);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

function isValidTag(tag: string): boolean {
  return /^@[A-Za-z0-9][A-Za-z0-9_./:-]*$/.test(tag);
}

async function copyTerminalCommand(target: RunTarget, args: string[], message: string): Promise<void> {
  await vscode.env.clipboard.writeText(quoteForTerminal(target.cli.executable, [...target.cli.argsPrefix, ...args]));
  void vscode.window.showInformationMessage(`${message} copied to the clipboard.`);
}

async function currentTargets(deps: CommandDeps): Promise<RunTarget[]> {
  return deps.discovery.currentTargets.length > 0 ? deps.discovery.currentTargets : deps.discovery.refreshTargets();
}

async function targetById(deps: CommandDeps, id: string): Promise<RunTarget | undefined> {
  return (await currentTargets(deps)).find((target) => target.id === id);
}

async function pickArtifact(artifacts: ArtifactRecord[], title: string): Promise<ArtifactRecord | undefined> {
  const picked = await vscode.window.showQuickPick(
    artifacts.map((artifact) => ({ label: artifact.label, description: artifact.path, artifact })),
    { title },
  );
  return picked?.artifact;
}

async function targetForArtifact(deps: CommandDeps, artifact: ArtifactRecord): Promise<RunTarget | undefined> {
  const ids = artifact.targetIds ?? [artifact.targetId];
  const targets = (await currentTargets(deps)).filter((target) => ids.includes(target.id));
  if (targets.length <= 1) { return targets[0]; }
  const picked = await vscode.window.showQuickPick(targets.map((target) => ({
    label: targetLabel(target), description: target.configFile ?? target.cwd, target,
  })), { title: 'Choose CLI config for this shared artifact' });
  return picked?.target;
}

function failedSelection(run: CompanionRunSummary, rootDir?: string): import('./core/runArguments').RunSelection {
  const files = [...new Set(run.failures.flatMap((failure) => failure.file ? [failure.file] : []))];
  const effectiveFiles = files.length > 0 ? files : run.selection.files;
  const filters = run.failures.flatMap((failure) => (
    failure.file && failure.titlePath && failure.titlePath.length > 0
      ? [fullTitleFilter(failure.titlePath, failure.file, rootDir)]
      : []
  ));
  return {
    files: effectiveFiles,
    titleFilters: filters.length > 0 ? filters : run.selection.titleFilters,
    line: files.length === 0 ? run.selection.line : undefined,
    locations: run.failures.every((failure) => failure.file && failure.line)
      ? run.failures.map((failure) => ({ file: failure.file!, line: failure.line!, column: failure.column }))
      : files.length === 0 ? run.selection.locations : undefined,
  };
}

async function focusCompanionFor(target: RunTarget): Promise<void> {
  if (settingsFor(target).sidebarAutoFocus) {
    await focusCompanionView();
  }
}

async function focusCompanionView(): Promise<void> {
  await vscode.commands.executeCommand('workbench.view.extension.playwrightCodeLensRunner');
  await vscode.commands.executeCommand('playwrightCodeLensRunner.testsView.focus').then(undefined, () => undefined);
}

async function focusNativeResults(file: string | undefined): Promise<void> {
  if (new Settings(file ? vscode.Uri.file(file) : undefined).sidebarAutoFocus) {
    await vscode.commands.executeCommand('workbench.view.extension.test');
  }
}

/** Lets Microsoft's asynchronous URI dispatch start before changing views. */
function scheduleNativeFocus(file: string): void {
  setTimeout(() => {
    void focusNativeResults(file);
  }, 5_000);
}

async function showReportCommand(deps: CommandDeps): Promise<void> {
  const target = await pickTarget(deps, 'Show HTML report for which Playwright config?');
  if (target) {
    deps.reportSession.launch(target);
    await focusCompanionFor(target);
  }
}

async function showTraceCommand(deps: CommandDeps, uri: vscode.Uri | undefined): Promise<void> {
  let zip = uri;
  if (!zip) {
    const picked = await vscode.window.showOpenDialog({
      filters: { 'Playwright Trace': ['zip'] },
      canSelectMany: false,
      title: 'Select a Playwright trace',
    });
    zip = picked?.[0];
  }
  if (!zip) {
    return;
  }
  const target = await deps.discovery.nearestTargetForPath(zip.fsPath)
    ?? await pickTarget(deps, 'Show trace with which Playwright config?');
  if (target) {
    runInTerminal(target, 'Playwright Trace', ['show-trace', zip.fsPath]);
  }
}

async function recordTestCommand(deps: CommandDeps, folder: vscode.Uri | undefined): Promise<void> {
  const target = folder
    ? await deps.discovery.nearestTargetForPath(folder.fsPath) ?? await pickTarget(deps)
    : await pickTarget(deps);
  if (!target) {
    return;
  }
  const directory = folder?.fsPath ?? target.configDir;
  let filename = 'sample.spec.ts';
  let counter = 0;
  const fs = await import('fs');
  while (fs.existsSync(path.join(directory, filename))) {
    filename = `sample${++counter}.spec.ts`;
  }
  const input = await vscode.window.showInputBox({
    prompt: 'Filename for the recorded test',
    value: filename,
    placeHolder: 'e.g. sample.spec.ts',
    valueSelection: [0, filename.indexOf('.spec')],
  });
  if (input) {
    runInTerminal(target, 'Playwright Codegen', ['codegen', '--output', path.join(directory, input)]);
  }
}

function runInTerminal(target: RunTarget, name: string, args: string[]): void {
  const terminal = createCliTerminal(target, name, args);
  terminal.show(true);
}

async function selectionAtCursor(deps: CommandDeps): Promise<EditorTestSelection | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return undefined;
  }
  const target = await targetForFile(deps, editor.document.uri.fsPath, { silent: true });
  if (!target) {
    return undefined;
  }
  const model = await deps.discovery.discoverForFile(target, editor.document.uri.fsPath);
  if (!model) {
    return undefined;
  }
  const selections = editorSelectionsForFile(model, editor.document.uri.fsPath, editor.document.uri.toString());
  const cursor = editor.selection.active;
  let best = selections.find((selection) => selection.kind === 'file');
  for (const selection of selections) {
    if (selection.kind === 'file') {
      continue;
    }
    const position = new vscode.Position(selection.position.line, selection.position.character);
    if (position.isAfter(cursor)) {
      continue;
    }
    if (!best || selection.position.line > best.position.line
      || (selection.position.line === best.position.line && selection.position.character >= best.position.character)) {
      best = selection;
    }
  }
  return best;
}

async function fileSelectionForUri(deps: CommandDeps, uri: vscode.Uri): Promise<EditorTestSelection | undefined> {
  const target = await targetForFile(deps, uri.fsPath);
  if (!target) {
    return undefined;
  }
  const model = await deps.discovery.discoverForFile(target, uri.fsPath);
  const discovered = model
    ? editorSelectionsForFile(model, uri.fsPath, uri.toString()).find((selection) => selection.kind === 'file')
    : undefined;
  return discovered ?? {
    kind: 'file',
    targetId: target.id,
    uri: uri.toString(),
    file: uri.fsPath,
    position: { line: 0, character: 0 },
  };
}

async function prepareCompanionSelection(
  deps: CommandDeps,
  requested: EditorTestSelection,
): Promise<{ target: RunTarget; selection: EditorTestSelection } | undefined> {
  const result = await prepareSelection(requested, {
    openDocument: () => vscode.workspace.openTextDocument(vscode.Uri.parse(requested.uri)),
    afterSave: () => deps.discovery.refreshSavedFiles([requested.file]),
    resolveTarget: () => requested.discoverySource !== 'ast' && requested.targetId
      ? targetById(deps, requested.targetId)
      : deps.discovery.resolveTargetForFile(requested.file, { prompt: false }),
    discover: (target) => deps.discovery.discoverForFile(target, requested.file),
    revision: (target) => deps.discovery.revisionFor(target.id),
  });
  if (result.error !== undefined) {
    void vscode.window.showInformationMessage(result.error);
    return undefined;
  }
  return result;
}

function selectionStillCurrent(deps: CommandDeps, target: RunTarget, selection: EditorTestSelection): boolean {
  const document = vscode.workspace.textDocuments.find((document) => document.uri.toString() === selection.uri);
  const current = document && !document.isDirty && document.version === selection.documentVersion
    && deps.discovery.revisionFor(target.id) === selection.discoveryRevision;
  if (!current) {
    void vscode.window.showInformationMessage('The test or its configuration changed while preparing the run. Choose the action again.');
  }
  return Boolean(current);
}

async function targetForSelection(deps: CommandDeps, selection: EditorTestSelection): Promise<RunTarget | undefined> {
  const targets = deps.discovery.currentTargets.length > 0
    ? deps.discovery.currentTargets
    : await deps.discovery.refreshTargets();
  return targets.find((target) => target.id === selection.targetId)
    ?? targetForFile(deps, selection.file);
}

async function targetScopeForCommand(
  deps: CommandDeps,
  selection: EditorTestSelection | undefined,
  title: string,
): Promise<{ target: RunTarget; file?: string } | undefined> {
  if (isEditorSelection(selection)) {
    const target = await targetForSelection(deps, selection);
    return target ? { target, file: selection.file } : undefined;
  }
  const activeDocument = vscode.window.activeTextEditor?.document;
  if (activeDocument && isConfiguredPlaywrightDocument(activeDocument)) {
    const activeUri = activeDocument.uri;
    const target = await targetForFile(deps, activeUri.fsPath, { silent: true });
    if (target) {
      return { target, file: activeUri.fsPath };
    }
  }
  const target = await pickTarget(deps, title);
  return target ? { target } : undefined;
}

function isConfiguredPlaywrightDocument(document: vscode.TextDocument): boolean {
  return document.uri.scheme === 'file'
    && vscode.languages.match(
      { scheme: 'file', pattern: new Settings(document.uri).codeLensPattern },
      document,
    ) > 0;
}

async function pickTarget(deps: CommandDeps, title = 'Select a Playwright config'): Promise<RunTarget | undefined> {
  const targets = deps.discovery.currentTargets.length > 0
    ? deps.discovery.currentTargets
    : await deps.discovery.refreshTargets();
  if (targets.length === 0) {
    void vscode.window.showInformationMessage('No Playwright configs found in this workspace.');
    return undefined;
  }
  if (targets.length === 1) {
    return targets[0];
  }
  const picked = await vscode.window.showQuickPick(
    targets.map((target) => ({ label: targetLabel(target), target })),
    { title },
  );
  return picked?.target;
}

async function targetForFile(
  deps: CommandDeps,
  fsPath: string,
  options: { silent?: boolean } = {},
): Promise<RunTarget | undefined> {
  const best = await deps.discovery.resolveTargetForFile(fsPath);
  if (!best && !options.silent) {
    void vscode.window.showInformationMessage('No Playwright configs found in this workspace.');
  }
  return best;
}

function isEditorSelection(value: unknown): value is EditorTestSelection {
  return Boolean(
    value
    && typeof value === 'object'
    && 'kind' in value
    && 'targetId' in value
    && 'position' in value,
  );
}

function isUri(value: unknown): value is vscode.Uri {
  return Boolean(value && typeof value === 'object' && 'scheme' in value && 'fsPath' in value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function initialTestsForSelection(
  deps: CommandDeps,
  target: RunTarget,
  selection: EditorTestSelection,
): Promise<CompanionTestItem[] | undefined> {
  try {
    const model = await deps.discovery.discoverForFile(target, selection.file);
    if (!model) {
      return undefined;
    }
    const uri = selection.uri ?? vscode.Uri.file(selection.file).toString();
    const selections = editorSelectionsForFile(model, selection.file, uri).filter((s) => s.kind === 'test');
    if (selections.length === 0) {
      return undefined;
    }
    const matched = selection.kind === 'file'
      ? selections
      : selections.filter((s) => isSelectionMatch(s, selection));
    const targetTests = matched;
    return targetTests.flatMap((selection) => (selection.titlePaths ?? [selection.titlePath ?? []])
      .map((titlePath) => ({ ...selection, titlePath })))
      .filter((candidate) => selection.kind !== 'test' || selection.titlePaths?.length !== 1
        || JSON.stringify(candidate.titlePath) === JSON.stringify(selection.titlePaths[0]))
      .map((s) => {
        const title = s.titlePath.length > 0 ? s.titlePath.join(' › ') : s.fullTitle ?? 'Playwright test';
        const line = s.position.line + 1;
        return {
          id: JSON.stringify([s.file, line, s.position.character + 1, s.titlePath]),
          title,
          file: s.file,
          line,
          column: s.position.character + 1,
          titlePath: s.titlePath,
          status: 'pending' as const,
        };
      });
  } catch {
    return undefined;
  }
}

function isSelectionMatch(candidate: EditorTestSelection, target: EditorTestSelection): boolean {
  if (candidate.file !== target.file) {
    return false;
  }
  if (target.kind === 'test') {
    return candidate.position.line === target.position.line
      && candidate.position.character === target.position.character;
  }
  if (target.kind === 'suite' && candidate.titlePath && target.titlePath) {
    return target.titlePath.every((seg, i) => candidate.titlePath?.[i] === seg);
  }
  return true;
}
