import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../extension';
import { resolveRunTarget } from '../../runTarget';
import { Settings } from '../../settings';
import { CompanionCliRunRequest } from '../../core/companionTypes';

suite('multi-root workspace discovery', () => {
  let api: ExtensionApi;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<ExtensionApi>('rungruch.playwright-codelens-runner');
    assert.ok(extension, 'extension is installed in the development host');
    api = await extension.activate();
    assert.ok(api, 'extension activates in a trusted workspace');
    assert.strictEqual(vscode.workspace.workspaceFolders?.length, 2, 'both workspace roots are open');
    await api.discovery.refreshTargets();
  });

  test('CLI config selection follows the selected workspace folder', async () => {
    const folders = vscode.workspace.workspaceFolders!;
    const configurations = folders.map((folder) => vscode.workspace.getConfiguration('playwrightCodeLensRunner', folder.uri));
    const previous = configurations.map((config) => config.inspect<string[]>('configFiles')?.workspaceFolderValue);
    const settingsUris = folders.map((folder) => vscode.Uri.joinPath(folder.uri, '.vscode', 'settings.json'));
    const settingsExisted = await Promise.all(settingsUris.map((uri) => vscode.workspace.fs.stat(uri).then(() => true, () => false)));
    try {
      await configurations[0].update('configFiles', ['configs/playwright.config.ts'], vscode.ConfigurationTarget.WorkspaceFolder);
      await configurations[1].update('configFiles', ['playwright.config.ts'], vscode.ConfigurationTarget.WorkspaceFolder);
      const firstUri = vscode.Uri.joinPath(folders[0].uri, 'tests', 'root.spec.ts');
      const secondUri = vscode.Uri.joinPath(folders[1].uri, 'tests', 'app2.spec.ts');
      assert.deepStrictEqual(new Settings(firstUri).configFiles, ['configs/playwright.config.ts']);
      assert.deepStrictEqual(new Settings(secondUri).configFiles, ['playwright.config.ts']);
      await api.discovery.refreshTargets();
      const configs = api.discovery.currentTargets.map((target) => target.configFile ?? '');
      assert.strictEqual(configs.length, 2);
      assert.ok(configs.some((config) => config.endsWith(path.join('app1', 'configs', 'playwright.config.ts'))));
      assert.ok(configs.some((config) => config.endsWith(path.join('app2', 'playwright.config.ts'))));
    } finally {
      for (let index = 0; index < configurations.length; index++) {
        await configurations[index].update('configFiles', previous[index], vscode.ConfigurationTarget.WorkspaceFolder);
        if (!settingsExisted[index]) {
          await vscode.workspace.fs.delete(settingsUris[index]);
        }
      }
      await api.discovery.refreshTargets();
    }
  });

  test('discovers root, overlapping, sibling-testDir, and second-root configs', async () => {
    await api.discovery.refreshAll();
    const configs = api.discovery.currentTargets
      .map((target) => target.configFile ?? '')
      .filter((configFile) => configFile.length > 0)
      .sort();
    assert.strictEqual(configs.length, 5, `expected five configs, found: ${configs.join(', ')}`);
    assert.ok(configs.some((configFile) => configFile.endsWith(path.join('app1', 'playwright.config.ts'))));
    assert.ok(configs.some((configFile) => configFile.endsWith(path.join('app1', 'configs', 'playwright.config.ts'))));
    assert.ok(configs.some((configFile) => configFile.endsWith(path.join('app1', 'cross-root', 'playwright.config.ts'))));
    assert.ok(configs.some((configFile) => configFile.endsWith(path.join('app1', 'tests', 'playwright.config.ts'))));
    assert.ok(configs.some((configFile) => configFile.endsWith(path.join('app2', 'playwright.config.ts'))));

    for (const target of api.discovery.currentTargets) {
      assert.strictEqual(api.discovery.errorFor(target.id), undefined, `no discovery error for ${target.id}`);
      const model = await api.discovery.discover(target);
      assert.ok(model, `discovery succeeds for ${target.id}`);
    }
  });

  test('discovers the tests owned by each nested config', async () => {
    await api.discovery.refreshAll();
    for (const target of api.discovery.currentTargets) {
      const model = await api.discovery.discover(target);
      assert.ok(model);
      const titles = model.files.flatMap((file) => file.tests.map((test) => test.title));
      const expected = target.configFile?.includes(`${path.sep}cross-root${path.sep}`)
        || target.configFile?.includes(`${path.sep}app2${path.sep}`)
        ? ['app2 test']
        : ['app1 test'];
      assert.deepStrictEqual(titles, expected, `tests owned by ${target.configFile}`);
    }
  });

  test('lists both workspace roots and keeps overlapping configs distinct in Test Explorer', async () => {
    await api.explorer.initialize();
    await api.explorer.selectConfig(undefined);
    const workspaces = api.explorer.getChildren().filter((node) => node.kind === 'workspace');
    assert.strictEqual(workspaces.length, 2);
    const configs = workspaces.flatMap((workspace) => api.explorer.getChildren(workspace));
    assert.strictEqual(configs.length, 5);
    assert.strictEqual(new Set(configs.map((node) => node.id)).size, 5);
    for (const config of configs) {
      const descendants = (node: Parameters<typeof api.explorer.getChildren>[0]): ReturnType<typeof api.explorer.getChildren> =>
        api.explorer.getChildren(node).flatMap((child) => [child, ...descendants(child)]);
      const files = descendants(config).filter((node) => node.kind === 'file');
      assert.strictEqual(files.length, 1);
      const tests = files.flatMap((file) => api.explorer.getChildren(file));
      assert.strictEqual(tests.length, 1);
      assert.ok(api.explorer.selectionFor(tests[0]));
    }
  });

  test('focuses the config in the selected workspace root', async () => {
    const target = api.discovery.currentTargets.find((target) => target.workspaceFolder.index === 1)!;
    try {
      await api.explorer.selectConfig(target.id);
      const roots = api.explorer.getChildren();
      assert.strictEqual(api.explorer.browseState.selectedTargetId, target.id);
      assert.strictEqual(api.controls.state.scope, target.workspaceFolder.name);
      const workspaces = roots.filter((node) => node.kind === 'workspace');
      assert.strictEqual(workspaces.length, 1);
      assert.ok(workspaces[0].kind === 'workspace' && workspaces[0].folder.uri.toString() === target.workspaceFolder.uri.toString());
      assert.ok(api.explorer.getChildren(workspaces[0]).every((node) => node.kind !== 'config'));
    } finally {
      await api.explorer.selectConfig(undefined);
    }
  });

  test('isolates Run Settings by folder and remembers the All configs workspace for the session', async () => {
    const folders = vscode.workspace.workspaceFolders!;
    const configurations = folders.map((folder) => vscode.workspace.getConfiguration('playwrightCodeLensRunner', folder.uri));
    const previous = configurations.map((config) => config.inspect('companion.workers')?.workspaceFolderValue);
    const settingsFiles = folders.map((folder) => vscode.Uri.joinPath(folder.uri, '.vscode', 'settings.json'));
    const savedSettings = await Promise.all(settingsFiles.map((uri) => vscode.workspace.fs.readFile(uri).then((bytes) => bytes, () => undefined)));
    const targets = folders.map((folder) => api.discovery.currentTargets.find((target) => target.workspaceFolder.uri.toString() === folder.uri.toString())!);
    try {
      await configurations[0].update('companion.workers', 2, vscode.ConfigurationTarget.WorkspaceFolder);
      await configurations[1].update('companion.workers', 3, vscode.ConfigurationTarget.WorkspaceFolder);
      await api.explorer.selectConfig(targets[1].id);
      assert.strictEqual(api.controls.state.values['companion.workers'], '3');
      await api.controls.handleMessage({ type: 'setting', key: 'companion.workers', value: '50%' });
      assert.strictEqual(new Settings(folders[0].uri).companionWorkers, '2');
      assert.strictEqual(new Settings(folders[1].uri).companionWorkers, '50%');
      await api.explorer.selectConfig(undefined);
      assert.strictEqual(api.controls.state.workspaceUri, folders[0].uri.toString());
      assert.strictEqual(api.controls.state.selectWorkspace, true);
      await api.controls.handleMessage({ type: 'workspace', uri: folders[1].uri.toString() });
      await api.explorer.selectConfig(targets[0].id);
      assert.strictEqual(api.controls.state.values['companion.workers'], '2');
      await api.explorer.selectConfig(undefined);
      assert.strictEqual(api.controls.state.workspaceUri, folders[1].uri.toString());
      assert.strictEqual(api.controls.state.values['companion.workers'], '50%');
    } finally {
      for (let index = 0; index < configurations.length; index++) {
        await configurations[index].update('companion.workers', previous[index], vscode.ConfigurationTarget.WorkspaceFolder);
        const saved = savedSettings[index];
        if (saved) { await vscode.workspace.fs.writeFile(settingsFiles[index], saved); }
        else {
          await vscode.workspace.fs.delete(settingsFiles[index]);
          const directory = vscode.Uri.joinPath(folders[index].uri, '.vscode');
          if (!(await vscode.workspace.fs.readDirectory(directory)).length) { await vscode.workspace.fs.delete(directory); }
        }
      }
      await api.explorer.selectConfig(undefined);
    }
  });

  test('runs with the owning folder settings when the config is in another workspace root', async () => {
    const folders = vscode.workspace.workspaceFolders!;
    const configurations = folders.map((folder) => vscode.workspace.getConfiguration('playwrightCodeLensRunner', folder.uri));
    const files = folders.map((folder) => vscode.Uri.joinPath(folder.uri, '.vscode', 'settings.json'));
    const saved = await Promise.all(files.map((uri) => vscode.workspace.fs.readFile(uri).then((bytes) => bytes, () => undefined)));
    const values = [
      { 'companion.workers': 2, 'companion.headed': false, updateSnapshots: 'config', updateSourceMethod: 'config' },
      { configFiles: ['../app1/playwright.config.ts'], 'companion.workers': 5, 'companion.headed': true,
        updateSnapshots: 'none', updateSourceMethod: 'patch', 'flakeLab.workers': 7, 'sidebar.autoFocus': false },
    ];
    const previous = values.map((entries, index) => Object.keys(entries).map((key) => [key, configurations[index].inspect(key)?.workspaceFolderValue] as const));
    const run = api.runner.run;
    const requests: CompanionCliRunRequest[] = [];
    try {
      for (let index = 0; index < values.length; index++) {
        for (const [key, value] of Object.entries(values[index])) { await configurations[index].update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
      }
      await api.explorer.refresh();
      const target = api.discovery.currentTargets.find((target) => target.workspaceFolder.index === 1)!;
      assert.strictEqual(vscode.workspace.getWorkspaceFolder(vscode.Uri.file(target.configFile!))?.index, 0);
      await api.explorer.selectConfig(target.id);
      const descendants = (node?: Parameters<typeof api.explorer.getChildren>[0]): ReturnType<typeof api.explorer.getChildren> =>
        api.explorer.getChildren(node).flatMap((child) => [child, ...descendants(child)]);
      const node = descendants().find((node) => node.kind === 'test')!;
      assert.ok(node.kind === 'test' && node.selection);
      api.runner.run = async (_target, request) => {
        requests.push(request);
        return { ...request, id: 'shared-config-scope', status: 'passed', startedAt: Date.now(), durationMs: 1,
          total: 1, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [] };
      };
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runExplorerItem', node);
      await vscode.commands.executeCommand('playwrightCodeLensRunner.flakeLab', node.selection);
      assert.strictEqual(requests.length, 2);
      assert.strictEqual(requests[0].args[requests[0].args.indexOf('--workers') + 1], '5');
      assert.ok(requests[0].args.includes('--headed'));
      assert.ok(requests[0].args.includes('--update-snapshots=none'));
      assert.strictEqual(requests[0].args[requests[0].args.indexOf('--update-source-method') + 1], 'patch');
      assert.strictEqual(requests[1].args[requests[1].args.indexOf('--workers') + 1], '7');
      assert.ok(!requests[1].args.includes('--headed'));
    } finally {
      api.runner.run = run;
      for (let index = 0; index < configurations.length; index++) {
        for (const [key, value] of previous[index]) { await configurations[index].update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
        const contents = saved[index];
        if (contents) { await vscode.workspace.fs.writeFile(files[index], contents); }
        else {
          await vscode.workspace.fs.delete(files[index]);
          const directory = vscode.Uri.joinPath(folders[index].uri, '.vscode');
          if (!(await vscode.workspace.fs.readDirectory(directory)).length) { await vscode.workspace.fs.delete(directory); }
        }
      }
      await api.explorer.refresh();
      await api.explorer.selectConfig(undefined);
    }
  });

  test('scopes target identities by workspace even for one shared config', () => {
    const folders = vscode.workspace.workspaceFolders;
    assert.ok(folders?.[0] && folders[1]);
    const sharedConfig = vscode.Uri.joinPath(folders[0].uri, 'playwright.config.ts').fsPath;
    const first = resolveRunTarget(folders[0], sharedConfig, new Settings(folders[0].uri));
    const second = resolveRunTarget(folders[1], sharedConfig, new Settings(folders[1].uri));
    assert.notStrictEqual(first.id, second.id);
  });

  test('resolves and remembers an overlapping config with a sibling testDir noninteractively', async () => {
    const root = vscode.workspace.workspaceFolders?.[0];
    assert.ok(root, 'app1 workspace folder is open');
    const uri = vscode.Uri.joinPath(root.uri, 'tests', 'app1.spec.ts');
    const targets = app1Targets();
    const nested = targets.find((target) => target.configFile?.includes(`${path.sep}configs${path.sep}`));
    assert.ok(nested, 'nested sibling-testDir config is available');

    const context = discoveryContext();
    const key = configOwnerKey(uri.fsPath);
    try {
      await context.workspaceState.update(key, nested.id);
      const resolved = await api.discovery.resolveTargetForFile(uri.fsPath, { prompt: false });
      assert.strictEqual(resolved?.id, nested.id, 'noninteractive resolution honors persisted ownership');
      const model = await api.discovery.discoverForFile(nested, uri.fsPath);
      assert.ok(model?.files.some((file) => path.normalize(file.file) === path.normalize(uri.fsPath)));
    } finally {
      await context.workspaceState.update(key, undefined);
    }
  });

  test('honors a persisted config whose testDir crosses workspace roots', async () => {
    const app2 = vscode.workspace.workspaceFolders?.[1];
    assert.ok(app2, 'app2 workspace folder is open');
    const uri = vscode.Uri.joinPath(app2.uri, 'tests', 'app2.spec.ts');
    const crossRoot = app1Targets().find((target) => target.configFile?.includes(`${path.sep}cross-root${path.sep}`));
    assert.ok(crossRoot, 'cross-root config is available');

    const context = discoveryContext();
    const key = configOwnerKey(uri.fsPath);
    try {
      await context.workspaceState.update(key, crossRoot.id);
      const resolved = await api.discovery.resolveTargetForFile(uri.fsPath, { prompt: false });
      assert.strictEqual(resolved?.id, crossRoot.id);
      const model = await api.discovery.discoverForFile(crossRoot, uri.fsPath);
      assert.ok(model?.files.some((file) => path.normalize(file.file) === path.normalize(uri.fsPath)));
    } finally {
      await context.workspaceState.update(key, undefined);
    }
  });

  test('drops a persisted owner that no longer includes the file', async () => {
    const app1 = vscode.workspace.workspaceFolders?.[0];
    assert.ok(app1, 'app1 workspace folder is open');
    const uri = vscode.Uri.joinPath(app1.uri, 'tests', 'app1.spec.ts');
    const stale = app1Targets().find((target) => target.configFile === vscode.Uri.joinPath(app1.uri, 'playwright.config.ts').fsPath);
    assert.ok(stale, 'root config is available');
    const scoped = await api.discovery.discoverForFile(stale, uri.fsPath);
    assert.ok(scoped?.files.length, 'the owner starts valid');

    const context = discoveryContext();
    const key = configOwnerKey(uri.fsPath);
    const cacheKey = `${stale.id}\0${path.normalize(uri.fsPath)}`;
    const internals = api.discovery as unknown as { cache: { files: Map<string, typeof scoped> } };
    try {
      await context.workspaceState.update(key, stale.id);
      internals.cache.files.set(cacheKey, { ...scoped, files: [] });
      const resolved = await api.discovery.resolveTargetForFile(uri.fsPath, { prompt: false });
      assert.ok(resolved && resolved.id !== stale.id, 'another current owner replaces the stale choice');
      assert.strictEqual(context.workspaceState.get<string>(key), undefined, 'the stale persisted choice is cleared');
    } finally {
      internals.cache.files.delete(cacheKey);
      await context.workspaceState.update(key, undefined);
    }
  });

  test('refreshes the persisted owner instead of only the deepest config', async () => {
    const root = vscode.workspace.workspaceFolders?.[0];
    assert.ok(root, 'app1 workspace folder is open');
    const uri = vscode.Uri.joinPath(root.uri, 'tests', 'app1.spec.ts');
    const rootTarget = app1Targets().find((target) => target.configFile === vscode.Uri.joinPath(root.uri, 'playwright.config.ts').fsPath);
    assert.ok(rootTarget, 'app1 root config is available');

    const context = discoveryContext();
    const key = configOwnerKey(uri.fsPath);
    try {
      await context.workspaceState.update(key, rootTarget.id);
      await api.discovery.discoverForFile(rootTarget, uri.fsPath, undefined, true);
      const before = api.discovery.diagnosticsFor(rootTarget.id)?.startedAt ?? 0;
      await delay(5);
      const internals = api.discovery as unknown as {
        refreshForFiles(changes: Array<{ path: string; rescan: boolean }>): Promise<void>;
      };
      await internals.refreshForFiles([{ path: uri.fsPath, rescan: false }]);
      const after = api.discovery.diagnosticsFor(rootTarget.id)?.startedAt ?? 0;
      assert.ok(after > before, 'the persisted root owner is refreshed after its test file changes');
    } finally {
      await context.workspaceState.update(key, undefined);
    }
  });

  test('refreshes sibling and cross-root candidates when a new test file appears', async () => {
    await api.discovery.refreshAll();
    const targets = [...api.discovery.currentTargets];
    const before = new Map(targets.map((target) => [target.id, api.discovery.diagnosticsFor(target.id)?.startedAt ?? 0]));
    const app2 = vscode.workspace.workspaceFolders?.[1];
    assert.ok(app2, 'app2 workspace folder is open');
    const uri = vscode.Uri.joinPath(app2.uri, 'tests', `created-${Date.now()}.spec.ts`);
    await delay(5);
    try {
      await vscode.workspace.fs.writeFile(
        uri,
        Buffer.from("import { test } from '@playwright/test';\ntest('created test', async () => {});\n"),
      );
      await waitUntil(
        'all potential owners to refresh after file creation',
        () => targets.every((target) => (
          (api.discovery.diagnosticsFor(target.id)?.startedAt ?? 0) > (before.get(target.id) ?? 0)
        )),
      );
    } finally {
      try {
        await vscode.workspace.fs.delete(uri);
      } catch {
        // The test file may not exist if creation failed.
      }
    }
  });

  test('provides CodeLens actions in both workspace roots', async () => {
    await api.discovery.refreshAll();
    for (const [app, folder] of [['app1', 0], ['app2', 1]] as const) {
      const root = vscode.workspace.workspaceFolders?.[folder];
      assert.ok(root, `${app} workspace folder is open`);
      const uri = vscode.Uri.joinPath(root.uri, 'tests', `${app}.spec.ts`);
      await vscode.workspace.openTextDocument(uri);

      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri);
      const titles = new Set((lenses ?? []).map((lens) => lens.command?.title));
      assert.ok(titles.has('$(play) Run File'), `${app} Run File lens is present`);
      assert.ok(titles.has('$(play) Run Test'), `${app} Run Test lens is present`);
      assert.ok(titles.has('$(eye) Inspect Test'), `${app} Inspect Test lens is present`);
      assert.ok(titles.has('$(browser) Playwright UI'), `${app} Playwright UI lens is present`);
    }
  });

  function app1Targets() {
    return api.discovery.currentTargets.filter((target) => target.configFile?.includes(`${path.sep}app1${path.sep}`));
  }

  function discoveryContext(): vscode.ExtensionContext {
    return (api.discovery as unknown as { context: vscode.ExtensionContext }).context;
  }
});

function configOwnerKey(fsPath: string): string {
  return `playwrightCodeLensRunner.configOwner:${path.normalize(fsPath)}`;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntil(message: string, predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(50);
  }
  assert.fail(`timed out waiting for ${message}`);
}
