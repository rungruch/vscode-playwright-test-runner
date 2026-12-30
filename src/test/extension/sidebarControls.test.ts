import * as assert from 'assert';
import * as vscode from 'vscode';
import { CompanionCliRunRequest, CompanionRunSummary } from '../../core/companionTypes';
import { ExplorerTestNode } from '../../core/explorerTree';
import type { ExtensionApi } from '../../extension';
import { SETTINGS_NAMESPACE, Settings } from '../../settings';
import { ExplorerElement } from '../../testExplorer';

suite('Playwright sidebar controls', () => {
  let api: ExtensionApi;
  let settingsFile: vscode.Uri;
  let savedSettings: Uint8Array | undefined;
  suiteSetup(async () => {
    api = await vscode.extensions.getExtension<ExtensionApi>('rungruch.playwright-codelens-runner')!.activate();
    await api.explorer.refresh();
    settingsFile = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, '.vscode', 'settings.json');
    savedSettings = await vscode.workspace.fs.readFile(settingsFile).then((bytes) => bytes, () => undefined);
  });

  suiteTeardown(async () => {
    if (savedSettings) { await vscode.workspace.fs.writeFile(settingsFile, savedSettings); }
    else {
      await vscode.workspace.fs.delete(settingsFile).then(undefined, () => undefined);
      const directory = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, '.vscode');
      if (!(await vscode.workspace.fs.readDirectory(directory)).length) { await vscode.workspace.fs.delete(directory); }
    }
  });

  test('search retains complete executable scopes and recovery rows without discovery', async () => {
    await api.explorer.selectConfig(undefined);
    const all = elements();
    const suite = all.find((node): node is ExplorerTestNode => node.kind === 'suite' && node.label === 'nested suite')!;
    const child = elements(suite).find((node) => node.kind === 'test')!;
    const file = all.find((node) => node.kind === 'file' && node.targetId === suite.targetId && node.selection?.file === suite.selection?.file)!;
    const originalRefresh = api.discovery.refreshInventory;
    const originalRun = api.runner.run;
    const configuration = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE);
    const previousFocus = configuration.inspect('sidebar.autoFocus')?.globalValue;
    await configuration.update('sidebar.autoFocus', false, vscode.ConfigurationTarget.Global);
    const requests: CompanionCliRunRequest[] = [];
    api.runner.run = async (_target, request) => { requests.push(request); return summary(request); };
    api.discovery.refreshInventory = async () => assert.fail('search must not discover');
    try {
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', file);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', suite);
      api.explorer.setSearch(`"${child.label}"`);
      await waitUntil(() => api.explorer.browseState.query.length > 0);
      assert.ok(api.explorer.browseState.matching < api.explorer.browseState.total);
      assert.ok(elements().filter((node) => node.kind === 'config').every((node) => node.targetId === suite.targetId));
      for (const original of [file, suite]) {
        const projected = elements().find((node) => node.id === original.id)!;
        assert.ok(projected);
        assert.strictEqual(api.explorer.selectionFor(projected), api.explorer.selectionFor(original));
        const item = api.explorer.getTreeItem(projected);
        assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
        assert.match(typeof item.tooltip === 'string' ? item.tooltip : item.tooltip!.value, /hidden by search/);
        await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', projected);
      }
      assert.deepStrictEqual(requests[2].selection, requests[0].selection);
      assert.deepStrictEqual(requests[3].selection, requests[1].selection);
      assert.deepStrictEqual(requests[2].initialTests, requests[0].initialTests);
      assert.deepStrictEqual(requests[3].initialTests, requests[1].initialTests);
      const target = api.discovery.currentTargets.find((target) => target.id === suite.targetId)!;
      const internals = api.discovery as unknown as { emitter: vscode.EventEmitter<{ target: typeof target; error?: string; model?: ReturnType<typeof api.discovery.cachedModel> }> };
      internals.emitter.fire({ target, error: 'Search recovery fixture' });
      api.explorer.setSearch('no-matches-for-this-query');
      await waitUntil(() => api.explorer.browseState.matching === 0);
      assert.ok(elements().some((node) => node.kind === 'retry' && node.targetId === target.id));
      assert.ok(elements().some((node) => node.kind === 'details' && node.targetId === target.id));
      assert.ok(elements().some((node) => node.kind === 'runHistory'));
      internals.emitter.fire({ target, model: api.discovery.cachedModel(target.id) });
    } finally {
      api.explorer.setSearch('');
      await waitUntil(() => api.explorer.browseState.query === '');
      api.runner.run = originalRun;
      api.discovery.refreshInventory = originalRefresh;
      await api.explorer.refresh();
      await configuration.update('sidebar.autoFocus', previousFocus, vscode.ConfigurationTarget.Global);
    }
  });

  test('validates inputs before saving and reflects externally changed folder settings', async () => {
    const target = api.discovery.currentTargets[0];
    await api.explorer.selectConfig(target.id);
    const configuration = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE, target.workspaceFolder.uri);
    const previous = configuration.inspect('companion.workers')?.workspaceFolderValue;
    try {
      await assert.rejects(api.controls.handleMessage({ type: 'setting', key: 'companion.workers', value: '0%' }), /positive integer/);
      assert.strictEqual(configuration.inspect('companion.workers')?.workspaceFolderValue, previous);
      await api.controls.handleMessage({ type: 'setting', key: 'companion.workers', value: '50%' });
      assert.strictEqual(new Settings(vscode.Uri.file(target.configFile!)).companionWorkers, '50%');
      await configuration.update('companion.workers', 3, vscode.ConfigurationTarget.WorkspaceFolder);
      assert.strictEqual(api.controls.state.values['companion.workers'], '3');
    } finally {
      await configuration.update('companion.workers', previous, vscode.ConfigurationTarget.WorkspaceFolder);
      await api.explorer.selectConfig(undefined);
    }
  });

  test('routes maintenance to the selected target and asks in All configs without changing selection', async () => {
    const target = api.discovery.currentTargets[0];
    const refresh = api.discovery.refreshInventory;
    const details = api.discovery.showDiagnostics;
    const picker = vscode.window.showQuickPick;
    const calls: Array<string | undefined> = [];
    api.discovery.refreshInventory = async (id) => { calls.push(id); };
    api.discovery.showDiagnostics = (id) => { calls.push(id); };
    vscode.window.showQuickPick = (async (items: readonly (vscode.QuickPickItem & { target: typeof target })[]) =>
      items.find((item) => item.target.id === target.id)) as unknown as typeof vscode.window.showQuickPick;
    try {
      await api.explorer.selectConfig(target.id);
      await api.controls.handleMessage({ type: 'action', action: 'refresh' });
      await api.controls.handleMessage({ type: 'action', action: 'diagnostics' });
      await api.explorer.selectConfig(undefined);
      await api.controls.handleMessage({ type: 'action', action: 'refresh' });
      await api.controls.handleMessage({ type: 'action', action: 'diagnostics' });
      assert.deepStrictEqual(calls, [target.id, target.id, undefined, target.id]);
      assert.strictEqual(api.explorer.browseState.selectedTargetId, undefined);
    } finally {
      api.discovery.refreshInventory = refresh;
      api.discovery.showDiagnostics = details;
      vscode.window.showQuickPick = picker;
      await api.explorer.selectConfig(undefined);
    }
  });

  test('preserves resolved custom CLI arguments and suppresses quick-control duplicates', async () => {
    const target = api.discovery.currentTargets.find((target) => target.configFile?.endsWith('playwright.config.ts'))!;
    const configuration = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE, target.workspaceFolder.uri);
    const values = { 'companion.workers': '50%', runOptions: ['--workers=2', '--output=${workspaceFolder}/custom output'], 'sidebar.autoFocus': false };
    const previous = Object.keys(values).map((key) => [key, configuration.inspect(key)?.workspaceFolderValue] as const);
    const originalRun = api.runner.run;
    const requests: CompanionCliRunRequest[] = [];
    try {
      for (const [key, value] of Object.entries(values)) { await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
      await api.explorer.refresh();
      await api.explorer.selectConfig(target.id);
      const node = elements().find((node) => node.kind === 'test' && node.label === 'dynamic case 2')!;
      api.runner.run = async (_target, request) => { requests.push(request); return summary(request); };
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', node);
      assert.strictEqual(requests.length, 1);
      const workspace = target.workspaceFolder.uri.fsPath.replaceAll('\\', '/');
      assert.ok(requests[0].args.includes(`--output=${workspace}/custom output`), JSON.stringify(requests[0].args));
      assert.ok(requests[0].args.includes('--workers=2'));
      assert.ok(!requests[0].args.includes('--workers'));
      assert.ok(api.controls.state.custom.includes('companion.workers'));
      assert.ok(api.controls.state.custom.includes('flakeLab.workers'));
    } finally {
      api.runner.run = originalRun;
      for (const [key, value] of previous) { await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
      await api.explorer.refresh();
      await api.explorer.selectConfig(undefined);
    }
  });

  test('reads current regular settings for every failed rerun batch', async () => {
    await api.explorer.refresh();
    const cases = elements().filter((node): node is ExplorerTestNode => node.kind === 'test' && node.label.startsWith('dynamic case '));
    const target = api.discovery.currentTargets.find((target) => target.id === cases[0].targetId)!;
    const ordinary = elements().find((node): node is ExplorerTestNode => node.kind === 'test'
      && node.targetId === target.id && node.label === 'nested test')!;
    assert.ok(ordinary, 'a separate declaration is available for the second rerun batch');
    const failed: CompanionRunSummary = { ...summary({ kind: 'companion-run', targetId: target.id, cwd: target.cwd,
      args: ['test', '--workers', '9'], env: {}, selection: { files: [], titleFilters: [] }, projects: [] }),
      status: 'failed', failures: [...cases.slice(0, 2), ordinary].map((node) => ({ title: node.label, file: node.selection!.file,
        line: node.selection!.position.line + 1, column: node.selection!.position.character + 1, titlePath: node.selection!.titlePath })) };
    const originalDiscover = api.discovery.discoverForFile;
    const discoveries: string[] = [];
    api.discovery.discoverForFile = (owner, file, ...rest) => {
      discoveries.push(file);
      return originalDiscover.call(api.discovery, owner, file, ...rest);
    };
    const originalRun = api.runner.run;
    const runsDescriptor = Object.getOwnPropertyDescriptor(api.runner, 'runs');
    Object.defineProperty(api.runner, 'runs', { configurable: true, get: () => [failed] });
    const configuration = vscode.workspace.getConfiguration(SETTINGS_NAMESPACE, target.workspaceFolder.uri);
    const values = { 'companion.headed': true, 'companion.workers': '50%', 'companion.openTraceOnFailure': true,
      updateSnapshots: 'none', updateSourceMethod: 'patch', 'sidebar.autoFocus': false };
    const previous = Object.keys(values).map((key) => [key, configuration.inspect(key)?.workspaceFolderValue] as const);
    const requests: CompanionCliRunRequest[] = [];
    api.runner.run = async (_target, request) => { requests.push(request); return summary(request); };
    try {
      for (const [key, value] of Object.entries(values)) {
        await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder);
      }
      await vscode.commands.executeCommand('playwrightCodeLensRunner.rerunFailedCli', failed.id);
      assert.strictEqual(requests.length, 1);
      assert.strictEqual(requests[0].batches?.length, 2);
      assert.strictEqual(discoveries.filter((file) => file === cases[0].selection!.file).length, 1,
        'all generated failures in the file share one discovery');
      for (const args of [requests[0].args, ...requests[0].batches!.map((batch) => batch.args)]) {
        assert.ok(args.includes('--headed'));
        assert.strictEqual(args[args.indexOf('--workers') + 1], '50%');
        assert.strictEqual(args[args.indexOf('--trace') + 1], 'retain-on-failure');
        assert.strictEqual(args[args.indexOf('--update-source-method') + 1], 'patch');
        assert.ok(args.includes('--update-snapshots=none'));
        assert.ok(!args.includes('9'));
      }
    } finally {
      api.runner.run = originalRun;
      api.discovery.discoverForFile = originalDiscover;
      if (runsDescriptor) { Object.defineProperty(api.runner, 'runs', runsDescriptor); }
      else { Reflect.deleteProperty(api.runner, 'runs'); }
      for (const [key, value] of previous) { await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
    }
  });

  test('installs selected browsers with the chosen target CLI, directory, and environment', async () => {
    await api.explorer.selectConfig(undefined);
    const target = api.discovery.currentTargets[0];
    const picker = vscode.window.showQuickPick;
    const createTerminal = vscode.window.createTerminal;
    const environment = target.env;
    target.env = { ...environment, SIDEBAR_INSTALL_TARGET: 'originating config' };
    let options: vscode.TerminalOptions | undefined;
    let shown = 0;
    vscode.window.createTerminal = ((value: vscode.TerminalOptions) => {
      options = value;
      return { show: () => { shown++; } } as unknown as vscode.Terminal;
    }) as typeof vscode.window.createTerminal;
    vscode.window.showQuickPick = (async (items: readonly (vscode.QuickPickItem & { target?: typeof target })[], options?: vscode.QuickPickOptions) =>
      options?.canPickMany ? items.filter((item) => item.label === 'Chromium')
        : items.find((item) => item.target?.id === target.id)) as unknown as typeof vscode.window.showQuickPick;
    try {
      await api.controls.handleMessage({ type: 'action', action: 'install' });
      assert.ok(options);
      assert.strictEqual(options.cwd, target.cwd);
      assert.deepStrictEqual((options.shellArgs as string[]).slice(1), [target.cli.executable, ...target.cli.argsPrefix, 'install', 'chromium']);
      assert.strictEqual(options.env?.SIDEBAR_INSTALL_TARGET, 'originating config');
      assert.strictEqual(shown, 1);
      assert.strictEqual(api.explorer.browseState.selectedTargetId, undefined);
    } finally {
      target.env = environment;
      vscode.window.showQuickPick = picker;
      vscode.window.createTerminal = createTerminal;
    }
  });

  function elements(parent?: ExplorerElement): ExplorerElement[] {
    return api.explorer.getChildren(parent).flatMap((node) => [node, ...elements(node)]);
  }
});

function summary(request: CompanionCliRunRequest): CompanionRunSummary {
  return { ...request, id: 'controls-fixture', status: 'passed', startedAt: Date.now(), durationMs: 1,
    total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!predicate()) {
    if (Date.now() > deadline) { assert.fail('Sidebar state did not settle'); }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
