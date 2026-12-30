import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { PlaywrightCodeLensProvider } from '../../codeLens';
import { CompanionCliRunner } from '../../companionRunner';
import { CompanionOutput } from '../../companionOutput';
import { isInventoryTarget } from '../../configDiscovery';
import { CompanionCliRunRequest, CompanionRunSummary } from '../../core/companionTypes';
import { PlaywrightDiagnosticsManager } from '../../diagnostics';
import { DiscoveryService } from '../../discoveryService';
import { DiscoveryWatchers } from '../../discoveryWatchers';
import { RunTarget } from '../../runTarget';
import { Settings } from '../../settings';
import { ArtifactService } from '../../artifactService';
import { createCliTerminal } from '../../terminal';

suite('responsive editor and concurrent companion runs', () => {
  const delayedDisposals: vscode.Disposable[] = [];
  suiteTeardown(async () => {
    for (const disposable of delayedDisposals) {
      await disposable.dispose();
    }
  });
  test('launches an integrated CLI terminal with literal argv, independent of the default shell', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright terminal '));
    const output = path.join(directory, 'argv.json');
    const extension = vscode.extensions.getExtension('rungruch.playwright-codelens-runner');
    assert.ok(extension);
    const values = ['space path', 'quote"here', "it's", '$x;&|', '%USERPROFILE%', 'end\\'];
    const terminal = createCliTerminal(fakeTarget(directory), 'Playwright argv regression', [
      '-e', 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))', '--', output, ...values,
    ], path.join(extension.extensionPath, 'dist', 'terminalLauncher.cjs'));
    const closed = new Promise<void>((resolve) => {
      const listener = vscode.window.onDidCloseTerminal((candidate) => {
        if (candidate === terminal) {
          listener.dispose();
          resolve();
        }
      });
    });
    try {
      let content: string | undefined;
      const deadline = Date.now() + 10_000;
      while (!content && Date.now() < deadline) {
        content = await fs.readFile(output, 'utf8').catch(() => undefined);
        if (!content) { await new Promise(resolve => setTimeout(resolve, 50)); }
      }
      assert.ok(content, 'terminal relay actually executes the CLI');
      assert.deepStrictEqual(JSON.parse(content), values);
    } finally {
      terminal.dispose();
      await closed;
      // Windows can briefly retain the working directory after the terminal closes.
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  test('keeps browser modes independent and lets explicit config opt out of the default', async () => {
    const configuration = vscode.workspace.getConfiguration('playwrightCodeLensRunner');
    const keys = ['browser', 'inspector.browser', 'companion.browser', 'flakeLab.browser'];
    const saved = keys.map((key) => configuration.inspect<string>(key)?.globalValue);
    const settings = new Settings();
    try {
      for (const key of keys) { await configuration.update(key, undefined, vscode.ConfigurationTarget.Global); }
      await configuration.update('inspector.browser', 'firefox', vscode.ConfigurationTarget.Global);
      assert.deepStrictEqual([settings.inspectorBrowser, settings.companionBrowser, settings.flakeLabBrowser], ['firefox', 'config', 'config']);
      await configuration.update('browser', 'chromium', vscode.ConfigurationTarget.Global);
      assert.deepStrictEqual([settings.inspectorBrowser, settings.companionBrowser, settings.flakeLabBrowser], ['firefox', 'chromium', 'chromium']);
      await configuration.update('inspector.browser', 'config', vscode.ConfigurationTarget.Global);
      await configuration.update('flakeLab.browser', 'webkit', vscode.ConfigurationTarget.Global);
      assert.deepStrictEqual([settings.inspectorBrowser, settings.companionBrowser, settings.flakeLabBrowser], ['config', 'chromium', 'webkit']);
      await configuration.update('companion.browser', 'config', vscode.ConfigurationTarget.Global);
      assert.strictEqual(settings.companionBrowser, 'config');
    } finally {
      for (const [index, key] of keys.entries()) { await configuration.update(key, saved[index], vscode.ConfigurationTarget.Global); }
    }
  });

  test('coalesces artifact scans and rejects an older scan finishing last', async () => {
    let calls = 0;
    let releaseOld!: () => void;
    const old = new Promise<[]>(resolve => { releaseOld = () => resolve([]); });
    const service = new ArtifactService(async (roots) => {
      calls++;
      if (roots.some(root => root.targetIds.includes('old'))) { return old; }
      return [{ kind: 'report', path: '/new/report', label: 'New', modifiedAt: 1, targetId: 'new' }];
    });
    const oldTarget = { ...fakeTarget('/old'), id: 'old' };
    const newTarget = { ...fakeTarget('/new'), id: 'new' };
    try {
      const first = service.scan([oldTarget]);
      const same = service.scan([oldTarget]);
      await service.scan([newTarget]);
      releaseOld();
      await Promise.all([first, same]);
      assert.strictEqual(calls, 2);
      assert.strictEqual(service.artifacts[0].targetId, 'new');
    } finally { service.dispose(); }
  });

  test('shows only the selected historical output, including after restoration', async () => {
    const state = new Map<string, unknown>();
    const context = { asAbsolutePath: (file: string) => path.resolve(file),
      workspaceState: { get: (key: string) => state.get(key), update: async (key: string, value: unknown) => { state.set(key, value); } } } as unknown as vscode.ExtensionContext;
    const runner = new CompanionCliRunner(context);
    const target = fakeTarget(os.tmpdir());
    const request = syntheticRequest(target, 0, 1);
    const first = await runner.run(target, { ...request, args: ['-e', "process.stdout.write('output-old')", '--'] });
    await runner.run(target, { ...request, startedAt: 2, args: ['-e', "process.stdout.write('output-new')", '--'] });
    runner.dispose();
    const restored = new CompanionCliRunner(context);
    try {
      let shown: CompanionRunSummary | undefined;
      const output = (restored as unknown as { output: CompanionOutput }).output;
      output.show = (run) => { shown = run; };
      await restored.showOutput(first.id);
      assert.strictEqual(shown?.id, first.id);
      assert.ok(shown?.output?.includes('output-old'));
      assert.ok(!shown?.output?.includes('output-new'));
      assert.ok(shown?.output?.includes('\x1b[1;32mCompanion run passed'));
    } finally { restored.dispose(); }
  });

  test('renders colored output, buffers until the terminal opens, and isolates concurrent runs', () => {
    const terminals: Array<{ pty: vscode.Pseudoterminal; shown: number; disposed: boolean }> = [];
    const output = new CompanionOutput((options) => {
      const state = { pty: options.pty, shown: 0, disposed: false };
      terminals.push(state);
      return { show: () => state.shown++, dispose: () => { state.disposed = true; state.pty.close(); } } as unknown as vscode.Terminal;
    });
    const summary = (id: string): CompanionRunSummary => ({
      ...syntheticRequest(fakeTarget(os.tmpdir()), 0, 1), id, startedAt: 1, status: 'running', durationMs: 0,
      total: 1, passed: 0, failed: 0, skipped: 0, flaky: 0, failures: [], output: `\x1b[32m${id}\x1b[0m\n`,
    });
    try {
      output.show(summary('one'));
      output.append('one', 'before open\n');
      let one = '';
      terminals[0].pty.onDidWrite((text) => { one += text; });
      terminals[0].pty.open(undefined);
      assert.ok(one.includes('\x1b[32mone\x1b[0m\r\n'));
      assert.ok(one.includes('before open\r\n'));
      output.show(summary('one'));
      assert.strictEqual(terminals.length, 1, 'reopening output reuses the terminal');
      assert.strictEqual(terminals[0].shown, 2);
      output.show(summary('two'));
      let two = '';
      terminals[1].pty.onDidWrite((text) => { two += text; });
      terminals[1].pty.open(undefined);
      output.append('two', 'second run\n');
      output.append('one', 'first run\n');
      assert.ok(one.endsWith('first run\r\n'));
      assert.ok(!one.includes('second run'));
      assert.ok(two.endsWith('second run\r\n'));
      assert.ok(!two.includes('first run'));
      terminals[0].pty.close();
      output.show({ ...summary('one'), output: 'reopened snapshot\n' });
      assert.strictEqual(terminals.length, 3);
    } finally { output.dispose(); }
    assert.ok(terminals[1].disposed && terminals[2].disposed);
  });

  test('executes exact scopes as one managed run without losing earlier batch results', async () => {
    const runner = new CompanionCliRunner({ asAbsolutePath: (file: string) => path.resolve(file),
      workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext);
    const target = fakeTarget(os.tmpdir());
    const first = syntheticRequest(target, 20, 1);
    const second = { ...first, args: first.args.map(arg => arg.replaceAll('one', 'two')) };
    try {
      const final = await runner.run(target, { ...first, kind: 'rerun-failed', batches: [first, second].map(request => ({
        args: request.args, selection: request.selection, initialTests: [],
      })) });
      assert.strictEqual(final.passed, 2);
      assert.strictEqual(final.total, 2);
      assert.deepStrictEqual(final.tests?.map(test => test.title), ['one', 'two']);
      assert.strictEqual(runner.runs.length, 1);
    } finally { runner.dispose(); }
  });
  test('refreshes file content without another version probe and isolates cancelled callers', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codelens-discovery-'));
    const file = path.join(directory, 'one.spec.ts');
    const log = path.join(directory, 'calls.log');
    const report = { config: { rootDir: directory, projects: [{ name: 'chromium' }] }, suites: [{
      title: 'one.spec.ts', file, specs: [{ title: 'one', file, line: 1, column: 1, tests: [{ projectName: 'chromium' }] }],
    }] };
    const target = fakeTarget(directory);
    target.cli.argsPrefix = ['-e', `
      const version = process.argv.includes('--version');
      require('fs').appendFileSync(${JSON.stringify(log)}, version ? 'version\\n' : 'list\\n');
      setTimeout(() => process.stdout.write(version ? 'Version 1.62.1' : ${JSON.stringify(JSON.stringify(report))}), 30);
    `, '--'];
    const discovery = new DiscoveryService({ workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext);
    const internals = discovery as unknown as {
      targets: RunTarget[];
      refreshForFiles(changes: Array<{ path: string; rescan: boolean }>): Promise<void>;
      invalidateTarget(id: string, retire: boolean, clearCli: boolean): void;
    };
    internals.targets = [target];
    const firstCaller = new vscode.CancellationTokenSource();
    try {
      await discovery.discover(target);
      await internals.refreshForFiles([{ path: file, rescan: false }]);
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nlist\nlist\n');
      assert.strictEqual(discovery.cachedModel(target.id), undefined);
      assert.deepStrictEqual(discovery.knownProjects(target.id), ['chromium']);
      await discovery.discoverForFile(target, file);
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nlist\nlist\n');

      internals.invalidateTarget(target.id, false, false);
      const first = discovery.discoverForFile(target, file, firstCaller.token);
      const second = discovery.discoverForFile(target, file);
      firstCaller.cancel();
      assert.strictEqual(await first, undefined);
      assert.ok((await second)?.files.length);
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nlist\nlist\nlist\n');

      internals.invalidateTarget(target.id, false, false);
      const stale = discovery.discoverForFile(target, file);
      internals.invalidateTarget(target.id, false, false);
      assert.strictEqual(await stale, undefined);
      assert.ok((await discovery.discoverForFile(target, file))?.files.length);
    } finally {
      firstCaller.dispose();
      discovery.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('renders and reuses source actions while ownership is blocked', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codelens-static-'));
    const uri = vscode.Uri.file(path.join(directory, 'cold.spec.ts'));
    await fs.writeFile(uri.fsPath, "import { test } from '@playwright/test';\ntest('cold test', async () => {});\n");
    const document = await vscode.workspace.openTextDocument(uri);
    const event = new vscode.EventEmitter<never>();
    let release!: () => void;
    const blocked = new Promise<undefined>((resolve) => { release = () => resolve(undefined); });
    let requests = 0;
    const target = fakeTarget(directory);
    let revision = 0;
    let response: Promise<RunTarget | undefined> = Promise.resolve(target);
    const discovery = {
      onDidDiscover: event.event,
      onDidChangeTargets: event.event,
      revisionFor: () => revision,
      provisionalTargetForFile: async () => target,
      cachedModelForFile: () => undefined,
      cachedModel: () => undefined,
      errorFor: () => undefined,
      resolveTargetForFile: () => { requests++; return response; },
    } as unknown as DiscoveryService;
    const provider = new PlaywrightCodeLensProvider(discovery);
    let reads = 0;
    const observedDocument = new Proxy({} as vscode.TextDocument, {
      get(_target, property) {
        return property === 'getText' ? () => { reads++; return document.getText(); } : Reflect.get(document, property);
      },
    });
    const cancellation = new vscode.CancellationTokenSource();
    const configuration = vscode.workspace.getConfiguration('playwrightCodeLensRunner', uri);
    const previousStatic = configuration.inspect<boolean>('codeLens.fastStaticDiscovery')?.globalValue;
    let timer: NodeJS.Timeout | undefined;
    try {
      await provider.provideCodeLenses(observedDocument, cancellation.token);
      await new Promise(resolve => setImmediate(resolve));
      await provider.provideCodeLenses(observedDocument, cancellation.token);
      assert.strictEqual(requests, 1, 'live refreshes reuse a resolved owner');
      revision++;
      response = blocked;
      const lenses = await Promise.race([
        provider.provideCodeLenses(observedDocument, cancellation.token),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('CodeLens waited for blocked ownership discovery')), 1000); }),
      ]);
      assert.ok(lenses.some((lens) => lens.command?.title === '$(play) Run Test'));
      assert.ok(lenses.every((lens) => lens.command?.arguments?.[0]?.discoverySource === 'ast'));
      await provider.provideCodeLenses(observedDocument, cancellation.token);
      assert.strictEqual(reads, 1, 'the same document version must not be parsed again');
      assert.strictEqual(requests, 2, 'a new discovery revision shares one fresh ownership request');
      await configuration.update('codeLens.fastStaticDiscovery', false, vscode.ConfigurationTarget.Global);
      let completed = false;
      const authoritative = provider.provideCodeLenses(observedDocument, cancellation.token).then(() => { completed = true; });
      await new Promise((resolve) => setImmediate(resolve));
      assert.strictEqual(completed, false, 'disabling static discovery must wait for the CLI owner');
      release();
      await authoritative;
    } finally {
      clearTimeout(timer);
      release();
      provider.dispose();
      event.dispose();
      cancellation.dispose();
      await configuration.update('codeLens.fastStaticDiscovery', previousStatic, vscode.ConfigurationTarget.Global);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('refreshes inventory owners when only the new directory is reported', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inventory-directory-'));
    const folder = vscode.Uri.file(path.join(root, 'added'));
    const data = vscode.Uri.file(path.join(root, 'data.json'));
    const target = fakeTarget(root);
    const events: string[] = [];
    const watchers = new DiscoveryWatchers({
      targets: () => [target], subscribed: () => true, reset: () => undefined, closed: () => undefined,
      refresh: (file, rescan, broad, owners) => {
        assert.strictEqual(rescan, false);
        assert.strictEqual(broad, false);
        assert.deepStrictEqual(owners, [target.id]);
        events.push(file);
      },
    });
    try {
      await fs.mkdir(path.join(folder.fsPath, 'nested'), { recursive: true });
      await fs.writeFile(path.join(folder.fsPath, 'nested', 'new.spec.ts'), '');
      await fs.writeFile(data.fsPath, '{}');
      watchers.updateInventory(target.id, {
        id: target.id, cwd: root, rootDir: root, projects: [], files: [], errors: [],
      }, false);
      // Simulate a watcher that never emitted the child file's create event.
      const inventory = watchers as unknown as { inventoryChanged(root: string, uri: vscode.Uri, created: boolean): Promise<void> };
      await inventory.inventoryChanged(root, data, true);
      await inventory.inventoryChanged(root, folder, true);
      assert.deepStrictEqual(events, [folder.fsPath]);
    } finally {
      watchers.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test('coalesces saves and CodeLens lookups into one file list, but lists the whole config for a helper', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'explorer-inventory-'));
    const file = path.join(directory, 'one.spec.ts');
    const log = path.join(directory, 'calls.log');
    const report = { config: { rootDir: directory }, suites: ['one', 'two'].map((title) => ({
      title: `${title}.spec.ts`, file: path.join(directory, `${title}.spec.ts`),
      specs: [{ id: title, title, file: path.join(directory, `${title}.spec.ts`), line: 1, column: 1 }],
    })) };
    const target = fakeTarget(directory);
    target.cli.argsPrefix = ['-e', `
      const version = process.argv.includes('--version');
      const filter = process.argv[4];
      const report = ${JSON.stringify(report)};
      if (filter) {
        report.suites = report.suites.filter(suite => new RegExp(filter).test(suite.file));
        for (const suite of report.suites) suite.specs[0].title += ' edited';
      }
      require('fs').appendFileSync(${JSON.stringify(log)}, version ? 'version\\n' : filter ? 'file\\n' : 'full\\n');
      setTimeout(() => process.stdout.write(version ? 'Version 1.62.1' : JSON.stringify(report)), 30);
    `, '--'];
    const discovery = new DiscoveryService({ workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext);
    const internals = discovery as unknown as { targets: RunTarget[] };
    internals.targets = [target];
    const subscription = discovery.subscribeInventory();
    try {
      const [original] = await Promise.all([discovery.discover(target), discovery.discover(target)]);
      assert.ok(original);
      const other = original.files[1];
      const previous = await discovery.discoverForFile(target, other.file);
      const saved = discovery.refreshSavedFiles([file, file]);
      assert.strictEqual(discovery.cachedModel(target.id), undefined, 'hide stale inventory immediately');
      const [, updated, visible, inventory] = await Promise.all([saved,
        discovery.discoverForFile(target, file), discovery.discoverForFile(target, other.file), discovery.discover(target)]);
      assert.strictEqual(inventory, discovery.cachedModel(target.id));
      assert.deepStrictEqual(inventory?.files.map(entry => entry.tests[0].title), ['one edited', 'two']);
      assert.strictEqual(inventory?.files[1], other);
      assert.strictEqual(discovery.cachedModelForFile(target.id, other.file), previous);
      assert.deepStrictEqual(visible?.files, [other]);
      assert.deepStrictEqual(updated?.files, [inventory?.files[0]]);
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nfull\nfile\n');

      const helper = path.join(directory, 'shared.ts');
      await discovery.refreshSavedFiles([helper, helper]);
      assert.strictEqual(discovery.cachedModelForFile(target.id, file), undefined, 'a helper evicts scoped results');
      assert.strictEqual((await discovery.discoverForFile(target, file))?.files[0].tests[0].title, 'one');
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nfull\nfile\nfull\n');

      await discovery.refreshSavedFiles([file, helper, file]);
      assert.strictEqual(await fs.readFile(log, 'utf8'), 'version\nfull\nfile\nfull\nfull\n',
        'a coalesced helper change takes precedence over a spec edit');

      // Invalidate the target after the CLI returns, before the file can be merged.
      const published: string[] = [];
      const listener = discovery.onDidDiscover(event => {
        if (event.scopeFile === file && event.model) { void discovery.refreshSavedFiles([helper]); }
        if (!event.scopeFile && event.model) { published.push(event.model.files[0].tests[0].title); }
      });
      try {
        await discovery.refreshSavedFiles([file]);
        assert.deepStrictEqual(published, ['one'], 'a newer helper change supersedes an in-flight file patch');
      } finally { listener.dispose(); }
    } finally {
      subscription.dispose();
      discovery.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('clears discovery diagnostics only on the first edit with a stale diagnostic', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-diagnostics-'));
    const uri = vscode.Uri.file(path.join(directory, 'source.txt'));
    const manager = new PlaywrightDiagnosticsManager('test-diagnostics');
    const { collection } = manager as unknown as { collection: vscode.DiagnosticCollection };
    const remove = collection.delete.bind(collection);
    let deletes = 0;
    collection.delete = file => { if (file.fsPath === uri.fsPath) { deletes++; } remove(file); };
    try {
      await fs.writeFile(uri.fsPath, 'original');
      const document = await vscode.workspace.openTextDocument(uri);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(0, 0), 'edit ');
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.strictEqual(deletes, 0);
      const target = fakeTarget(directory);
      manager.updateFromDiscovery(target, {
        id: target.id, cwd: directory, rootDir: directory, files: [], projects: [], errors: ['error'],
        structuredErrors: [{ message: 'error', location: { file: uri.fsPath, line: 1, column: 1 } }],
      });
      assert.ok(collection.has(uri));
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(!collection.has(uri));
      assert.ok(await vscode.workspace.applyEdit(edit));
      await document.save();
      assert.strictEqual(deletes, 1);
    } finally {
      manager.dispose();
      // VS Code snapshots local history asynchronously after TextDocument.save().
      delayedDisposals.push({ dispose: () => fs.rm(directory, { recursive: true, force: true }) });
    }
  });

  test('rechecks configless package metadata only when the target is rebuilt', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'explorer-manifest-'));
    const manifest = path.join(directory, 'package.json');
    const target = fakeTarget(directory);
    target.cli.source = 'package-manager';
    try {
      assert.strictEqual(isInventoryTarget(target), false);
      await fs.writeFile(manifest, JSON.stringify({ devDependencies: { '@playwright/test': '*' } }));
      assert.strictEqual(isInventoryTarget(target), false);
      const rescanned = { ...target };
      assert.strictEqual(isInventoryTarget(rescanned), true);
      await fs.unlink(manifest);
      assert.strictEqual(isInventoryTarget(rescanned), true);
      assert.strictEqual(isInventoryTarget({ ...target }), false);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });

  test('does not invoke the CLI for unrelated configless inventory targets', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'explorer-unrelated-'));
    const target = fakeTarget(directory);
    target.cli.source = 'package-manager';
    const discovery = new DiscoveryService({ workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext);
    (discovery as unknown as { targets: RunTarget[] }).targets = [target];
    let calls = 0;
    discovery.refreshTargets = async () => [target];
    discovery.discover = async () => { calls++; return undefined; };
    try {
      await discovery.refreshInventory();
      assert.strictEqual(calls, 0);
      target.configFile = path.join(directory, 'playwright.config.ts');
      await discovery.refreshInventory();
      assert.strictEqual(calls, 1);
    } finally {
      delayedDisposals.push(discovery);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('bounds inactive discovery entries while retaining open documents and recently used files', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codelens-cache-'));
    const pinned = vscode.Uri.file(path.join(directory, 'open.spec.ts')).fsPath;
    await fs.writeFile(pinned, '');
    await vscode.workspace.openTextDocument(vscode.Uri.file(pinned));
    const target = fakeTarget(directory);
    const discovery = new DiscoveryService({ workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext);
    const internals = discovery as unknown as {
      cache: { files: Map<string, unknown> };
      recordDiagnostics(target: RunTarget, startedAt: number, version: string, args: string[], file: string, projects: string[], error: undefined): void;
    };
    const add = (file: string) => {
      internals.cache.files.set(`${target.id}\0${file}`, { id: target.id, files: [] });
      internals.recordDiagnostics(target, Date.now(), 'Version 1.62.1', [], file, [], undefined);
    };
    try {
      add(pinned);
      for (let index = 0; index < 128; index++) { add(path.join(directory, `${index}.spec.ts`)); }
      discovery.cachedModelForFile(target.id, path.join(directory, '0.spec.ts'));
      add(path.join(directory, 'new.spec.ts'));
      assert.strictEqual(internals.cache.files.size, 129);
      assert.ok(discovery.cachedModelForFile(target.id, pinned));
      assert.ok(discovery.cachedModelForFile(target.id, path.join(directory, '0.spec.ts')));
      assert.strictEqual(discovery.cachedModelForFile(target.id, path.join(directory, '1.spec.ts')), undefined);
      assert.strictEqual(discovery.diagnosticsFor(target.id, path.join(directory, '1.spec.ts')), undefined);
    } finally {
      // VS Code registers output channels asynchronously; dispose after this suite drains its RPC work.
      delayedDisposals.push(discovery);
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps concurrent runs ordered, serializes writes, and retains active runs when clearing history', async () => {
    const state = new Map<string, unknown>();
    let writes = 0;
    let maximumWrites = 0;
    const context = {
      asAbsolutePath: (file: string) => path.resolve(file),
      workspaceState: {
        get: (key: string) => state.get(key),
        update: async (key: string, value: unknown) => {
          maximumWrites = Math.max(maximumWrites, ++writes);
          await new Promise((resolve) => setTimeout(resolve, 5));
          state.set(key, value);
          writes--;
        },
      },
    } as unknown as vscode.ExtensionContext;
    const runner = new CompanionCliRunner(context);
    const target = fakeTarget(os.tmpdir());
    try {
      const older = runner.run(target, syntheticRequest(target, 350, 1));
      const newer = runner.run(target, syntheticRequest(target, 50, 2));
      const completedNewer = await newer;
      assert.strictEqual(runner.latestRun?.id, completedNewer.id);
      assert.ok(runner.hasActiveRun);
      const completedOlder = await older;
      assert.strictEqual(completedOlder.passed, 1);
      assert.strictEqual(runner.latestRun?.id, completedNewer.id, 'older completion must not steal latest');
      assert.strictEqual((state.get('companion.latestRun') as CompanionRunSummary).id, completedNewer.id);
      assert.strictEqual(maximumWrites, 1);

      const active = runner.run(target, syntheticRequest(target, 1000, 3));
      await runner.clearRuns();
      assert.strictEqual(runner.runs.length, 1);
      assert.strictEqual(runner.runs[0].status, 'running');
      runner.cancel(runner.runs[0].id);
      assert.strictEqual((await active).status, 'cancelled');
      assert.strictEqual(runner.hasActiveRun, false);
    } finally {
      runner.dispose();
    }
  });

  test('publishes final results immediately without a later live publication', async () => {
    const runner = new CompanionCliRunner({
      asAbsolutePath: (file: string) => path.resolve(file),
      workspaceState: { get: () => undefined, update: async () => undefined },
    } as unknown as vscode.ExtensionContext);
    const target = fakeTarget(os.tmpdir());
    const statuses: string[] = [];
    const listener = runner.onDidChange((summary) => { if (summary) { statuses.push(summary.status); } });
    try {
      const final = await runner.run(target, syntheticRequest(target, 0, Date.now()));
      assert.strictEqual(final.passed, 1);
      assert.strictEqual(final.activeTests, 0);
      const count = statuses.length;
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.strictEqual(statuses.length, count);
      assert.strictEqual(statuses.at(-1), 'passed');
    } finally {
      listener.dispose();
      runner.dispose();
    }
  });
});

function fakeTarget(directory: string): RunTarget {
  return {
    id: 'runtime-test', cwd: directory, configDir: directory,
    workspaceFolder: { name: 'runtime-test', index: 0, uri: vscode.Uri.file(directory) },
    cli: { executable: process.execPath, argsPrefix: [], source: 'explicit' }, env: {}, runOptions: [],
  };
}

function syntheticRequest(target: RunTarget, delay: number, startedAt: number): CompanionCliRunRequest {
  const script = `
    const test = { id: 'one', title: 'one', titlePath: ['one'], file: '/tmp/one.spec.ts', line: 1, column: 1 };
    const emit = event => process.stdout.write('\\u001ePLAYWRIGHT_CODELENS_EVENT:' + JSON.stringify({version: 1, runId: process.env.PLAYWRIGHT_CODELENS_RUN_ID, ...event}) + '\\n');
    emit({type: 'plan', total: 1, tests: [test]});
    emit({type: 'testBegin', test, retry: 0, workerIndex: 0});
    setTimeout(() => emit({type: 'testEnd', test, retry: 0, workerIndex: 0, status: 'passed', outcome: 'expected', durationMs: 1, willRetry: false}), ${delay});
  `;
  return {
    kind: 'companion-run', targetId: target.id, cwd: target.cwd, env: {},
    args: ['-e', script, '--'], startedAt, projects: [], selection: { files: [], titleFilters: [] },
  };
}
