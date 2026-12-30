import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { CompanionCliRunRequest } from '../../core/companionTypes';
import { ExplorerFilter } from '../../core/explorerFilter';
import { ExplorerResultProjector } from '../../core/explorerResults';
import { ExplorerTestNode } from '../../core/explorerTree';
import { DiscoveredConfig } from '../../core/model';
import { TargetDiscovery } from '../../discoveryService';
import type { ExtensionApi } from '../../extension';
import { RunTarget } from '../../runTarget';
import { ExplorerElement } from '../../testExplorer';

suite('Playwright Test Explorer', () => {
  let api: ExtensionApi;
  let fixture: vscode.WorkspaceFolder;
  let initialRoots: ExplorerElement[];
  let initialElements: ExplorerElement[];

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<ExtensionApi>('rungruch.playwright-codelens-runner');
    assert.ok(extension);
    api = await extension.activate();
    fixture = vscode.workspace.workspaceFolders![0];
    await waitUntil('automatic complete inventory', () => tests().some((node) => node.label === 'dynamic case 2')
      && !elements().some((node) => node.kind === 'message' && node.loading));
    initialRoots = api.explorer.getChildren();
    initialElements = elements();
    await api.explorer.selectConfig(undefined);
    await api.explorer.initialize();
  });

  suiteTeardown(async () => {
    const workspace = initialRoots.find((node) => node.kind === 'workspace');
    await api.explorer.selectConfig(workspace?.kind === 'workspace' ? workspace.targetId : undefined);
  });

  test('defaults to one config with a native workspace and no duplicate selector', () => {
    assert.strictEqual(initialRoots[0].kind, 'workspace');
    assert.ok(initialRoots[0].kind === 'workspace' && initialRoots[0].targetId);
    assert.ok(!initialElements.some((node) => node.kind === 'config'));
    assert.ok(api.controls.state.browse.configs.length > 0);
  });

  test('switches configs without discovery and remembers the choice through refresh', async () => {
    const target = api.discovery.currentTargets.find((target) => target.configFile?.endsWith('playwright.no-db.config.ts'))!;
    const originalRefresh = api.discovery.refreshInventory;
    let refreshes = 0;
    api.discovery.refreshInventory = async () => { refreshes++; };
    try {
      await api.explorer.selectConfig(target.id);
      assert.strictEqual(refreshes, 0);
      const roots = api.explorer.getChildren();
      assert.strictEqual(api.explorer.browseState.selectedTargetId, target.id);
      const workspace = roots[0];
      assert.ok(workspace.kind === 'workspace' && workspace.targetId === target.id);
      assert.ok(!elements().some((node) => node.kind === 'config'));
      assert.ok(tests().length > 0 && tests().every((node) => node.targetId === target.id));
      const context = (api.explorer as unknown as { context: vscode.ExtensionContext }).context;
      assert.strictEqual(context.workspaceState.get('explorer.config'), target.id);
      discoveryInternals().targetsEmitter.fire(api.discovery.currentTargets);
      assert.deepStrictEqual(api.explorer.getChildren(), roots);
      const folder = api.explorer.getChildren(workspace)[0];
      assert.strictEqual(api.explorer.getParent(folder)?.id, workspace.id);
      assert.ok(elements().some((node) => node.kind === 'runHistory'));
    } finally {
      api.discovery.refreshInventory = originalRefresh;
      await api.explorer.selectConfig(undefined);
    }
  });

  test('routes the config picker, cancellation, and All configs without changing file ownership', async () => {
    const target = api.discovery.currentTargets[0];
    const originalPicker = vscode.window.showQuickPick;
    let choice: string | undefined = target.id;
    let cancel = false;
    vscode.window.showQuickPick = (async (items: readonly (vscode.QuickPickItem & { targetId?: string })[]) => {
      assert.strictEqual(items[0].label, 'All configs');
      assert.strictEqual(items.length, api.discovery.currentTargets.length + 1);
      return cancel ? undefined : items.find((item) => item.targetId === choice);
    }) as unknown as typeof vscode.window.showQuickPick;
    try {
      await vscode.commands.executeCommand('playwrightCodeLensRunner.selectExplorerConfig');
      assert.ok(tests().every((node) => node.targetId === target.id));
      const roots = api.explorer.getChildren();
      cancel = true;
      await vscode.commands.executeCommand('playwrightCodeLensRunner.selectExplorerConfig');
      assert.deepStrictEqual(api.explorer.getChildren(), roots);
      cancel = false;
      choice = undefined;
      await vscode.commands.executeCommand('playwrightCodeLensRunner.selectExplorerConfig');
      assert.strictEqual(api.explorer.browseState.selectedTargetId, undefined);
      assert.strictEqual(elements().filter((node) => node.kind === 'config').length, api.discovery.currentTargets.length);
      assert.ok(tests().every((node) => api.explorer.selectionFor(node)?.targetId === node.targetId));
    } finally {
      vscode.window.showQuickPick = originalPicker;
      await api.explorer.selectConfig(undefined);
    }
  });

  test('keeps discovery recovery available in the selected config and falls back after removal', async () => {
    const target = api.discovery.currentTargets[0];
    const internals = discoveryInternals();
    try {
      await api.explorer.selectConfig(target.id);
      internals.emitter.fire({ target, error: 'Broken selected config' });
      const workspace = api.explorer.getChildren()[0];
      assert.strictEqual(api.explorer.getTreeItem(workspace).description, 'Discovery failed');
      const actions = api.explorer.getChildren(workspace).filter((node) => node.kind === 'retry' || node.kind === 'details');
      assert.strictEqual(actions.length, 2);
      assert.ok(actions.every((node) => 'targetId' in node && node.targetId === target.id));
      internals.targetsEmitter.fire(api.discovery.currentTargets.filter((other) => other.id !== target.id));
      const fallback = api.explorer.getChildren()[0];
      assert.ok(fallback.kind === 'workspace' && fallback.targetId && fallback.targetId !== target.id);
      const roots = api.explorer.getChildren();
      await api.explorer.selectConfig(target.id);
      assert.deepStrictEqual(api.explorer.getChildren(), roots, 'a stale picker choice is ignored');
    } finally {
      internals.targetsEmitter.fire(api.discovery.currentTargets);
      internals.emitter.fire({ target, model: api.discovery.cachedModel(target.id) });
      await api.explorer.selectConfig(undefined);
    }
  });

  test('loads every config without requiring its tests to be opened', () => {
    const configs = elements().filter((node) => node.kind === 'config');
    assert.strictEqual(configs.length, api.discovery.currentTargets.length);
    for (const target of api.discovery.currentTargets) {
      const model = api.discovery.cachedModel(target.id);
      assert.ok(model, `complete discovery is available for ${target.configFile}`);
      const countSuite = (suite: DiscoveredConfig['files'][number]): number => suite.tests.length
        + suite.suites.reduce((count, child) => count + countSuite({ ...child, file: '', relativeFile: '' }), 0);
      assert.strictEqual(tests().filter((node) => node.targetId === target.id).length,
        model.files.reduce((count, file) => count + countSuite(file), 0));
    }
    const generated = tests().filter((node) => node.label.startsWith('dynamic case '));
    assert.deepStrictEqual(generated.map((node) => node.label), ['dynamic case 1', 'dynamic case 2', 'dynamic case 3']);
    assert.ok(generated.every((node) => node.sharedDeclaration));
    assert.ok(elements().some((node) => node.kind === 'suite' && node.label === 'nested suite'));
  });

  test('distinguishes runnable tests from skips and searches real JSON reporter tags', () => {
    const tagged = tests().find((node) => node.selection?.file.endsWith('tagged-suite.spec.ts'))!;
    assert.ok(tagged && !tagged.skipped);
    assert.deepStrictEqual(tagged.tags, ['@suite', '@test']);
    const search = new ExplorerFilter();
    const nodes = [tagged];
    assert.strictEqual(search.project(nodes, '@suite @test', fixture.uri.fsPath).matching, 1);
    assert.strictEqual(search.project(nodes, '!@test', fixture.uri.fsPath).matching, 0);
    assert.ok(tests().some((node) => node.label === 'skipped test' && node.skipped));
    assert.ok(tests().some((node) => node.label === 'adds numbers' && !node.skipped));
  });

  test('stale Run and Update Snapshots never fall through to an unrelated active editor', async () => {
    const restore = await configure({ 'sidebar.autoFocus': false, 'sidebar.runsEnabled': true });
    const originalRun = api.runner.run;
    const requests: CompanionCliRunRequest[] = [];
    api.runner.run = async (_target, request) => {
      requests.push(request);
      return { ...request, id: 'snapshot-scope', status: 'passed', startedAt: 1, durationMs: 1,
        total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
    };
    try {
      const active = tests().find((node) => node.label === 'adds numbers')!;
      await vscode.commands.executeCommand('playwrightCodeLensRunner.openExplorerItem', active);
      const node = tests().find((node) => node.label === 'dynamic case 2')!;
      const stale = { ...node, selection: { ...node.selection!, discoveryRevision: -1 } };
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', stale);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.updateSnapshots', stale);
      assert.strictEqual(requests.length, 0);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.updateSnapshots', node);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.updateSnapshots');
      assert.deepStrictEqual(requests.map((request) => request.selection.files[0]), [node.selection!.file, active.selection!.file]);
      assert.ok(requests.every((request) => request.args.includes('--update-snapshots')));
    } finally {
      api.runner.run = originalRun;
      await restore();
    }
  });

  test('opens the selected test at its source location', async () => {
    const node = tests().find((node) => node.label === 'dynamic case 2')!;
    await vscode.commands.executeCommand('playwrightCodeLensRunner.openExplorerItem', node);
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.toString(), node.selection?.uri);
    assert.strictEqual(vscode.window.activeTextEditor?.selection.start.line, node.selection?.position.line);
  });

  test('shows workspace-relative folders with filename labels and no execution actions', () => {
    const target = api.discovery.currentTargets.find((target) => target.configFile === path.join(fixture.uri.fsPath, 'playwright.config.ts'))!;
    const config = elements().find((node) => node.kind === 'config' && node.targetId === target.id)!;
    const folder = api.explorer.getChildren(config).find((node) => node.kind === 'folder' && node.label === 'tests');
    assert.ok(folder && folder.kind === 'folder');
    const item = api.explorer.getTreeItem(folder);
    assert.strictEqual(item.contextValue, 'playwrightExplorer.folder');
    assert.strictEqual(item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    assert.strictEqual(item.resourceUri?.fsPath, path.join(fixture.uri.fsPath, 'tests'));
    assert.strictEqual(item.command, undefined);
    assert.strictEqual(api.explorer.selectionFor(folder), undefined);
    const children = api.explorer.getChildren(folder);
    const labels = children.map((node) => node.label);
    assert.deepStrictEqual(labels, [...labels].sort((a, b) => a.localeCompare(b)));
    const nested = children.find((node) => node.kind === 'folder' && node.label === 'nested');
    assert.ok(nested);
    const file = children.find((node) => node.kind === 'file' && node.label === 'dynamic.spec.ts');
    assert.ok(file);
    assert.ok(api.explorer.getChildren(file).some((node) => node.label === 'dynamic case 2'));
    const ids = elements().filter((node) => node.kind === 'folder').map((node) => node.id);
    const model = api.discovery.cachedModel(target.id)!;
    discoveryInternals().emitter.fire({ target, model });
    assert.deepStrictEqual(elements().filter((node) => node.kind === 'folder').map((node) => node.id), ids);
  });

  test('runs exactly one generated case through the companion backend', async () => {
    const restoreSettings = await configure({ 'sidebar.autoFocus': false });
    const originalRun = api.runner.run;
    const captured: Array<{ target: RunTarget; request: CompanionCliRunRequest }> = [];
    api.runner.run = async (target, request) => {
      captured.push({ target, request });
      return { ...request, id: 'explorer-captured', startedAt: Date.now(), status: 'passed', durationMs: 1,
        total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
    };
    try {
      const node = tests().find((node) => node.label === 'dynamic case 2')!;
      assert.ok(api.explorer.selectionFor(node));
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', node);
      assert.strictEqual(captured.length, 1);
      assert.strictEqual(captured[0].target.id, node.targetId);
      assert.deepStrictEqual(captured[0].request.initialTests?.map((test) => test.titlePath), [['dynamic case 2']]);
      assert.strictEqual(captured[0].request.selection.titleFilters.length, 1);
      const summary = await originalRun.call(api.runner, captured[0].target, captured[0].request);
      assert.strictEqual(summary.total, 1);
      assert.strictEqual(summary.passed, 1);
      assert.deepStrictEqual(summary.tests?.map((test) => test.titlePath), [['dynamic case 2']]);
      const item = api.explorer.getTreeItem(node);
      const tooltip = typeof item.tooltip === 'string' ? item.tooltip : item.tooltip?.value;
      assert.ok(tooltip?.replace(/&nbsp;/g, ' ').includes('Run selects this exact case from the companion CLI.'));
      assert.ok(item.iconPath instanceof vscode.ThemeIcon);
      assert.strictEqual(item.iconPath.id, 'pass');
      assert.strictEqual(item.iconPath.color?.id, 'testing.iconPassed');
      assert.match(String(item.description), /^Passed/);
      const untouched = tests().find((test) => test.label === 'dynamic case 1')!;
      assert.ok(!String(api.explorer.getTreeItem(untouched).description).startsWith('Passed'));
      const history = api.explorer.getChildren().find((node) => node.kind === 'runHistory');
      assert.ok(history);
      const latest = api.explorer.getChildren(history).find((node) => node.kind === 'runItem' && node.runElement.type === 'run');
      assert.ok(latest);
      const show = api.runner.showOutput;
      let shown: string | undefined;
      api.runner.showOutput = async (id) => { shown = id; };
      try {
        await vscode.commands.executeCommand('playwrightCodeLensRunner.showCompanionOutput', latest);
        assert.strictEqual(shown, summary.id, 'history inline output resolves the selected run');
        shown = undefined;
        await vscode.commands.executeCommand('playwrightCodeLensRunner.showExplorerOutput', node);
        assert.strictEqual(shown, summary.id, 'test output resolves its own run');
      } finally { api.runner.showOutput = show; }
    } finally {
      api.runner.run = originalRun;
      await restoreSettings();
    }
  });

  test('keeps test inventory available when managed run results are disabled', async () => {
    const restore = await configure({ 'sidebar.runsEnabled': false });
    try {
      await waitUntil('hidden run history', () => !api.explorer.getChildren().some((node) => node.kind === 'runHistory'));
      const node = tests().find((node) => node.label === 'dynamic case 2')!;
      assert.ok(node && api.explorer.selectionFor(node));
      const item = api.explorer.getTreeItem(node);
      assert.ok(!item.contextValue?.endsWith('.result'));
      assert.ok(!String(item.description).startsWith('Passed'));
    } finally { await restore(); }
  });

  test('limits live projections to the selected config without refreshing browse controls', async () => {
    const restore = await configure({ 'sidebar.autoFocus': false, 'companion.showCliOutput': 'never' });
    const node = tests().find(test => test.label === 'dynamic case 2')!;
    const other = tests().find(test => test.targetId !== node.targetId)!;
    const { sidebar, resultProjector } = api.explorer as unknown as {
      sidebar: { refreshRuns(): void }; resultProjector: ExplorerResultProjector;
    };
    const originalProject = resultProjector.project;
    const execute = vscode.commands.executeCommand;
    const contexts: unknown[] = [];
    const projected = new Set<string>();
    let browse = 0;
    await api.explorer.selectConfig(node.targetId);
    const listener = api.explorer.onDidChangeBrowseState(() => { browse++; });
    const updates = api.runner.onDidChange(() => sidebar.refreshRuns());
    try {
      resultProjector.project = function (nodes, runs) {
        for (const entry of nodes) { projected.add(entry.targetId); }
        return originalProject.call(this, nodes, runs);
      };
      vscode.commands.executeCommand = ((id: string, ...args: unknown[]) => {
        if (id === 'setContext' && args[0] === 'playwrightCodeLensRunner.hasActiveRun') { contexts.push(args[1]); }
        return execute(id, ...args);
      }) as typeof execute;
      await execute('playwrightCodeLensRunner.runExplorerItem', node);
      assert.deepStrictEqual(contexts, [true, false]);
      assert.strictEqual(browse, 0);
      assert.deepStrictEqual([...projected], [node.targetId]);
      await api.explorer.selectConfig(other.targetId);
      assert.ok(projected.has(other.targetId));
      await api.explorer.selectConfig(node.targetId);
      assert.match(String(api.explorer.getTreeItem(node).description), /^Passed/);
      assert.strictEqual(browse, 2);
    } finally {
      listener.dispose();
      updates.dispose();
      vscode.commands.executeCommand = execute;
      resultProjector.project = originalProject;
      await api.explorer.selectConfig(undefined);
      await restore();
    }
  });

  test('keeps CodeLens results and output tied to each test after a narrow rerun', async () => {
    const restore = await configure({ 'sidebar.autoFocus': false, 'companion.showCliOutput': 'never', 'sidebar.historySize': 2 });
    const show = api.runner.showOutput;
    const uri = vscode.Uri.joinPath(fixture.uri, 'tests', 'example.spec.ts');
    const statuses = async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri))
      .filter(lens => lens.command?.title.startsWith('$(pass) Passed'));
    try {
      await vscode.workspace.openTextDocument(uri);
      const file = elements().find(node => node.kind === 'file' && node.selection?.uri === uri.toString());
      const first = tests().find(node => node.label === 'adds numbers');
      const second = tests().find(node => node.label === 'multiplies numbers');
      assert.ok(file && first?.selection && second?.selection);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', file);
      const full = api.runner.latestRun!;
      assert.strictEqual(full.status, 'passed');
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', second);
      const rerun = api.runner.latestRun!;
      assert.notStrictEqual(rerun.id, full.id);
      assert.strictEqual(rerun.total, 1);
      const lenses = await statuses();
      let shown: string | undefined;
      api.runner.showOutput = async id => { shown = id; };
      for (const [node, run] of [[first, full], [second, rerun]] as const) {
        assert.match(String(api.explorer.getTreeItem(node).description), /^Passed/);
        const command = lenses.find(lens => lens.range.start.line === node.selection!.position.line)?.command;
        assert.ok(command, `missing Passed lens for ${node.label}`);
        await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
        assert.strictEqual(shown, run.id);
      }

      const outside = tests().find(node => node.label === 'nested test');
      assert.ok(outside);
      let refreshed = false;
      const listener = api.runner.onDidChangeTests(event => {
        if (!event.files || event.files.includes(uri.fsPath)) { refreshed = true; }
      });
      try {
        await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', outside);
        assert.ok(refreshed, 'history eviction refreshes lenses in the file that lost results');
        assert.deepStrictEqual((await statuses()).map(lens => lens.range.start.line), [second.selection.position.line]);
      } finally { listener.dispose(); }
      await api.runner.clearRuns();
      assert.strictEqual((await statuses()).length, 0);
    } finally {
      api.runner.showOutput = show;
      await restore();
    }
  });

  test('scopes file and suite runs through the same companion dispatch', async () => {
    const restoreSettings = await configure({ 'sidebar.autoFocus': false });
    const originalRun = api.runner.run;
    const calls: CompanionCliRunRequest[] = [];
    const discover = api.discovery.discoverForFile;
    const files: string[] = [];
    api.discovery.discoverForFile = (target, file, ...args) => {
      files.push(file);
      return discover.call(api.discovery, target, file, ...args);
    };
    api.runner.run = async (_target, request) => {
      calls.push(request);
      return { ...request, id: 'explorer-scope', startedAt: Date.now(), status: 'passed', durationMs: 1,
        total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
    };
    try {
      const suite = elements().find((node) => node.kind === 'suite' && node.label === 'nested suite')!;
      assert.ok('selection' in suite && suite.selection);
      const file = elements().find((node) => node.kind === 'file' && node.selection?.file === suite.selection!.file
        && node.targetId === suite.targetId)!;
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', file);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', suite);
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(files.filter((file) => file === suite.selection!.file).length, 2,
        'each click verifies once and reuses its candidates for initial progress');
      assert.strictEqual(calls[0].targetId, suite.targetId);
      assert.deepStrictEqual(calls[0].selection.titleFilters, []);
      assert.strictEqual(calls[0].selection.line, undefined);
      assert.strictEqual(calls[1].selection.titleFilters.length, 1);
      assert.strictEqual(calls[1].selection.line, suite.selection!.position.line + 1);
    } finally {
      api.discovery.discoverForFile = discover;
      api.runner.run = originalRun;
      await restoreSettings();
    }
  });

  test('keeps complete snapshots for scoped reports and disables stale selections', () => {
    const node = tests().find((node) => node.label === 'dynamic case 2')!;
    const target = api.discovery.currentTargets.find((target) => target.id === node.targetId)!;
    const model = api.discovery.cachedModel(target.id)!;
    const emitter = discoveryInternals().emitter;
    const ids = tests().map((node) => node.id);
    let refreshes = 0;
    const listener = api.explorer.onDidChangeTreeData(() => { refreshes++; });
    try {
      emitter.fire({ target, model: { ...model, files: [] }, scopeFile: node.selection!.file });
      assert.deepStrictEqual(tests().map((node) => node.id), ids);
      assert.strictEqual(refreshes, 0, 'file-scoped reports do not refresh the complete inventory');
      emitter.fire({ target, invalidated: true });
      assert.strictEqual(refreshes, 1, 'invalidations still disable stale selections immediately');
      assert.deepStrictEqual(tests().map((node) => node.id), ids);
      assert.strictEqual(api.explorer.selectionFor(node), undefined);
      assert.strictEqual(api.explorer.getTreeItem(node).description, 'Outdated');
      emitter.fire({ target, model: { ...model, files: [] }, error: 'Broken fixture import' });
      assert.deepStrictEqual(tests().map((node) => node.id), ids);
      assert.strictEqual(api.explorer.selectionFor(node), undefined);
      assert.ok(elements().some((node) => node.kind === 'retry'));
      assert.ok(elements().some((node) => node.kind === 'details'));
      assert.ok(tests().some((other) => other.targetId !== target.id && api.explorer.selectionFor(other)));
    } finally {
      listener.dispose();
      emitter.fire({ target, model });
    }
  });

  test('routes discovery Details and Retry to the clicked config', async () => {
    const target = api.discovery.currentTargets[0];
    const originalRefresh = api.discovery.refreshInventory;
    const originalDetails = api.discovery.showDiagnostics;
    const calls: string[] = [];
    api.discovery.refreshInventory = async (id) => { calls.push(`retry:${id}`); };
    api.discovery.showDiagnostics = (id) => { calls.push(`details:${id}`); };
    try {
      const node = elements().find((node) => node.kind === 'config' && node.targetId === target.id);
      assert.ok(node);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.explorerDiscoveryDetails', node);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.retryExplorerDiscovery', node);
      assert.deepStrictEqual(calls, [`details:${target.id}`, `retry:${target.id}`]);
    } finally {
      api.discovery.refreshInventory = originalRefresh;
      api.discovery.showDiagnostics = originalDetails;
    }
  });

  test('refreshes creation, saved changes, and deletion without losing unrelated tests', async () => {
    const directory = vscode.Uri.joinPath(fixture.uri, 'tests', 'explorer-added');
    const uri = vscode.Uri.joinPath(directory, 'nested', 'explorer-change.spec.ts');
    const before = tests().find((node) => node.label === 'dynamic case 2')!.id;
    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(directory, 'nested'));
      await vscode.workspace.fs.writeFile(uri, Buffer.from("import { test } from '@playwright/test';\ntest('explorer created', async () => {});\n"));
      await waitUntil('created test', () => tests().some((node) => node.label === 'explorer created' && api.explorer.selectionFor(node)));
      assert.ok(elements().some((node) => node.kind === 'folder' && node.label === 'explorer-added'));
      await vscode.workspace.fs.writeFile(uri, Buffer.from("import { test } from '@playwright/test';\ntest('explorer changed', async () => {});\n"));
      await waitUntil('changed test', () => tests().some((node) => node.label === 'explorer changed' && api.explorer.selectionFor(node)));
      assert.ok(!tests().some((node) => node.label === 'explorer created'));
      assert.ok(tests().some((node) => node.id === before));
      await vscode.workspace.fs.delete(uri);
      await waitUntil('deleted test', () => !tests().some((node) => node.selection?.uri === uri.toString()));
      assert.ok(!elements().some((node) => node.kind === 'folder' && node.label === 'explorer-added'));
      assert.ok(tests().some((node) => node.id === before));
    } finally {
      await vscode.workspace.fs.delete(directory, { recursive: true }).then(() => undefined, () => undefined);
    }
  });

  test('saving a shared helper refreshes generated cases in both importing specs', async () => {
    const directory = vscode.Uri.joinPath(fixture.uri, 'tests', `shared-helper-${Date.now()}`);
    const helper = vscode.Uri.joinPath(directory, 'cases.ts');
    const titles = () => tests().filter(node => node.label.startsWith('shared helper ') && api.explorer.selectionFor(node))
      .map(node => node.label).sort();
    try {
      await vscode.workspace.fs.createDirectory(directory);
      await vscode.workspace.fs.writeFile(helper, Buffer.from("export const suffix = 'before';\n"));
      for (const name of ['a', 'b']) {
        const spec = vscode.Uri.joinPath(directory, `${name}.spec.ts`);
        await vscode.workspace.fs.writeFile(spec, Buffer.from(
          "import { test } from '@playwright/test';\nimport { suffix } from './cases';\n"
          + `test('shared helper ${name} ' + suffix, async () => {});\n`));
      }
      await waitUntil('both importing specs', () => titles().join() === 'shared helper a before,shared helper b before');
      const document = await vscode.workspace.openTextDocument(helper);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(helper, document.lineAt(0).range, "export const suffix = 'after';");
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(await document.save());
      await waitUntil('both new titles after saving only the helper', () =>
        titles().join() === 'shared helper a after,shared helper b after');
      assert.ok(tests().some(node => node.label === 'dynamic case 2' && api.explorer.selectionFor(node)));
    } finally {
      await vscode.workspace.fs.delete(directory, { recursive: true }).then(() => undefined, () => undefined);
      await api.explorer.refresh();
    }
  });

  test('adds and removes configs and treats a genuine empty inventory as success', async () => {
    const uri = vscode.Uri.joinPath(fixture.uri, 'playwright.explorer-empty.config.ts');
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from("export default { testDir: './tests', testMatch: 'explorer-nonexistent.spec.ts' };\n"));
      await waitUntil('empty config discovery', () => {
        const target = api.discovery.currentTargets.find((target) => target.configFile === uri.fsPath);
        return Boolean(target && api.discovery.cachedModel(target.id));
      });
      const target = api.discovery.currentTargets.find((target) => target.configFile === uri.fsPath)!;
      assert.strictEqual(api.discovery.errorFor(target.id), undefined);
      const config = elements().find((node) => node.kind === 'config' && node.targetId === target.id)!;
      assert.ok(api.explorer.getChildren(config).some((node) => node.label === 'No Playwright tests found.'));
      await vscode.workspace.fs.delete(uri);
      await waitUntil('removed config', () => !elements().some((node) => node.kind === 'config' && node.targetId === target.id));
    } finally {
      await vscode.workspace.fs.delete(uri).then(() => undefined, () => undefined);
    }
  });

  test('saves a dirty selection and rejects its stale payload after deletion', async () => {
    // A different path per host prevents restored editor buffers from reusing this fixture.
    const uri = vscode.Uri.joinPath(fixture.uri, 'tests', `explorer-dirty-${vscode.version}.spec.ts`);
    const source = "import { test } from '@playwright/test';\ntest('explorer dirty', async () => {});\n";
    const restoreSettings = await configure({ 'sidebar.autoFocus': false });
    const originalRun = api.runner.run;
    const calls: CompanionCliRunRequest[] = [];
    api.runner.run = async (_target, request) => {
      calls.push(request);
      return { ...request, id: 'explorer-dirty', startedAt: Date.now(), status: 'passed', durationMs: 1,
        total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
    };
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from(source));
      await waitUntil('dirty test discovered', () => tests().some((node) => node.label === 'explorer dirty' && api.explorer.selectionFor(node)));
      const node = tests().find((node) => node.label === 'explorer dirty')!;
      const document = await vscode.workspace.openTextDocument(uri);
      assert.strictEqual(document.getText(), source, 'the host opens a fresh fixture document');
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(1, 0), '// inserted before the declaration\n');
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(document.isDirty);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', node);
      assert.strictEqual(document.isDirty, false);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].selection.line, 3);
      await vscode.workspace.fs.delete(uri);
      await waitUntil('dirty file removed', () => !tests().some((node) => node.selection?.uri === uri.toString()));
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', node);
      assert.strictEqual(calls.length, 1);
    } finally {
      api.runner.run = originalRun;
      await vscode.workspace.fs.delete(uri).then(() => undefined, () => undefined);
      await restoreSettings();
    }
  });

  test('watches custom filenames independently of the CodeLens pattern', async () => {
    const configUri = vscode.Uri.joinPath(fixture.uri, 'playwright.explorer-custom.config.ts');
    const directory = vscode.Uri.joinPath(fixture.uri, 'tests', 'explorer-custom');
    const testUri = vscode.Uri.joinPath(directory, 'alpha.case.ts');
    try {
      await vscode.workspace.fs.createDirectory(directory);
      await vscode.workspace.fs.writeFile(configUri, Buffer.from("export default { testDir: './tests/nested', projects: [{ name: 'custom', testDir: './tests/explorer-custom', testMatch: '**/*.case.ts' }] };\n"));
      await waitUntil('custom config and empty directory', () => {
        const target = api.discovery.currentTargets.find((target) => target.configFile === configUri.fsPath);
        return Boolean(target && api.discovery.cachedModel(target.id));
      });
      await vscode.workspace.fs.writeFile(testUri, Buffer.from("import { test } from '@playwright/test';\ntest('custom explorer test', async () => {});\n"));
      await waitUntil('new custom test', () => tests().some((node) => node.label === 'custom explorer test' && api.explorer.selectionFor(node)));
      await vscode.workspace.fs.writeFile(testUri, Buffer.from("import { test } from '@playwright/test';\ntest('changed custom explorer test', async () => {});\n"));
      await waitUntil('saved custom test', () => tests().some((node) => node.label === 'changed custom explorer test' && api.explorer.selectionFor(node)));
      await vscode.workspace.fs.delete(testUri);
      await waitUntil('removed custom test', () => !tests().some((node) => node.selection?.uri === testUri.toString()));
    } finally {
      await vscode.workspace.fs.delete(configUri).then(() => undefined, () => undefined);
      await vscode.workspace.fs.delete(directory, { recursive: true }).then(() => undefined, () => undefined);
      await api.explorer.refresh();
    }
  });

  test('recovers automatically when an initially broken custom test is repaired', async () => {
    const configUri = vscode.Uri.joinPath(fixture.uri, 'playwright.explorer-recovery.config.ts');
    // Keep the custom project outside the other configs' test directories so
    // their inventory watchers cannot hide a missing watcher on this target.
    const directory = vscode.Uri.joinPath(fixture.uri, 'explorer-recovery');
    const testUri = vscode.Uri.joinPath(directory, 'broken.case.ts');
    try {
      await vscode.workspace.fs.createDirectory(directory);
      await vscode.workspace.fs.writeFile(testUri, Buffer.from('const broken = ;\n'));
      await vscode.workspace.fs.writeFile(configUri, Buffer.from("export default { testDir: './tests/nested', projects: [{ name: 'recovery', testDir: './explorer-recovery', testMatch: '**/*.case.ts' }] };\n"));
      await waitUntil('initial custom test discovery failure', () => {
        const target = api.discovery.currentTargets.find((target) => target.configFile === configUri.fsPath);
        return Boolean(target && api.discovery.errorFor(target.id));
      });
      const target = api.discovery.currentTargets.find((target) => target.configFile === configUri.fsPath)!;
      assert.strictEqual(api.discovery.cachedModel(target.id), undefined);
      const config = elements().find((node) => node.kind === 'config' && node.targetId === target.id)!;
      assert.ok(api.explorer.getChildren(config).some((node) => node.kind === 'retry'));

      await vscode.workspace.fs.writeFile(testUri, Buffer.from("import { test } from '@playwright/test';\ntest('repaired custom explorer test', async () => {});\n"));
      await waitUntil('automatic recovery after custom test repair', () => tests().some((node) =>
        node.targetId === target.id && node.label === 'repaired custom explorer test' && api.explorer.selectionFor(node)));
      assert.strictEqual(api.discovery.errorFor(target.id), undefined);
      assert.ok(!api.explorer.getChildren(config).some((node) => node.kind === 'retry'));
    } finally {
      await vscode.workspace.fs.delete(configUri).then(() => undefined, () => undefined);
      await vscode.workspace.fs.delete(directory, { recursive: true }).then(() => undefined, () => undefined);
      await api.explorer.refresh();
    }
  });

  test('surfaces a broken config and recovers after it is repaired', async () => {
    const configUri = vscode.Uri.joinPath(fixture.uri, 'playwright.explorer-broken.config.ts');
    try {
      await vscode.workspace.fs.writeFile(configUri, Buffer.from('export default {\n'));
      await waitUntil('broken config error', () => {
        const target = api.discovery.currentTargets.find((target) => target.configFile === configUri.fsPath);
        return Boolean(target && api.discovery.errorFor(target.id));
      });
      const target = api.discovery.currentTargets.find((target) => target.configFile === configUri.fsPath)!;
      const config = elements().find((node) => node.kind === 'config' && node.targetId === target.id)!;
      assert.ok(api.explorer.getChildren(config).some((node) => node.kind === 'retry'));
      assert.ok(tests().some((node) => node.label === 'dynamic case 2' && api.explorer.selectionFor(node)));
      await vscode.workspace.fs.writeFile(configUri, Buffer.from("export default { testDir: './tests', testMatch: 'dynamic.spec.ts' };\n"));
      await waitUntil('repaired config tests', () => tests().filter((node) => node.targetId === target.id && api.explorer.selectionFor(node)).length === 3);
      assert.strictEqual(api.discovery.errorFor(target.id), undefined);
    } finally {
      await vscode.workspace.fs.delete(configUri).then(() => undefined, () => undefined);
      await api.explorer.refresh();
    }
  });

  test('removes the final target and ignores unrelated configless folders', () => {
    const internals = discoveryInternals();
    try {
      internals.targetsEmitter.fire([]);
      assert.deepStrictEqual(api.explorer.getChildren().filter((node) => node.kind !== 'runHistory').map((node) => node.label), ['No Playwright projects found.']);
      const target: RunTarget = { ...api.discovery.currentTargets[0], id: 'unrelated', configFile: undefined,
        cwd: path.join(fixture.uri.fsPath, '..', '..', '..', '..', '..', '..', 'nonexistent-explorer-project'),
        cli: { executable: 'npx', argsPrefix: ['--no-install', 'playwright'], source: 'package-manager' } };
      internals.targetsEmitter.fire([target]);
      assert.deepStrictEqual(api.explorer.getChildren().filter((node) => node.kind !== 'runHistory').map((node) => node.label), ['No Playwright projects found.']);
      internals.targetsEmitter.fire([{ ...target, configFile: '/missing/playwright.config.ts' }]);
      internals.emitter.fire({ target, error: 'Playwright CLI not found' });
      assert.ok(elements().some((node) => node.kind === 'message' && node.error === 'Playwright CLI not found'));
    } finally {
      internals.targetsEmitter.fire(api.discovery.currentTargets);
      for (const target of api.discovery.currentTargets) {
        internals.emitter.fire({ target, model: api.discovery.cachedModel(target.id), error: api.discovery.errorFor(target.id) });
      }
    }
  });

  function elements(parent?: ExplorerElement): ExplorerElement[] {
    return api.explorer.getChildren(parent).flatMap((node) => [node, ...elements(node)]);
  }

  function tests(): ExplorerTestNode[] {
    return elements().filter((node): node is ExplorerTestNode => node.kind === 'test');
  }

  function discoveryInternals() {
    return api.discovery as unknown as {
      emitter: vscode.EventEmitter<TargetDiscovery>;
      targetsEmitter: vscode.EventEmitter<readonly RunTarget[]>;
    };
  }

  async function configure(values: Record<string, unknown>): Promise<() => Promise<void>> {
    const config = vscode.workspace.getConfiguration('playwrightCodeLensRunner', fixture.uri);
    const previous = Object.keys(values).map((key) => [key, config.inspect(key)?.globalValue] as const);
    for (const [key, value] of Object.entries(values)) {
      await config.update(key, value, vscode.ConfigurationTarget.Global);
    }
    return async () => {
      for (const [key, value] of previous) {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
      }
    };
  }
});

async function waitUntil(description: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      assert.fail(`Timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
