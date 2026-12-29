import * as assert from 'assert';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../extension';

suite('Playwright 1.38 compatibility smoke', () => {
  let api: ExtensionApi;
  let fixture: vscode.WorkspaceFolder;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<ExtensionApi>('rungruch.playwright-codelens-runner');
    assert.ok(extension, 'extension is installed in the development host');
    api = await extension.activate();
    assert.ok(api, 'extension activates in a trusted workspace');

    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'pw138 fixture workspace is open');
    fixture = folder;
  });

  test('discovers tests through the minimum supported Playwright release', async () => {
    await api.discovery.refreshAll();
    const target = api.discovery.currentTargets.find((candidate) => candidate.configFile?.endsWith('playwright.config.ts'));
    assert.ok(target, 'the pw138 fixture config is discovered');
    assert.strictEqual(api.discovery.errorFor(target.id), undefined, 'Playwright 1.38.0 satisfies the compatibility floor');

    const model = await api.discovery.discover(target);
    assert.ok(model, 'discovery succeeds on Playwright 1.38.0');
    const file = model.files.find((candidate) => candidate.relativeFile.endsWith('example.spec.ts'));
    assert.ok(file, 'example.spec.ts is discovered');
    const titles = [
      ...file.suites.flatMap((suite) => suite.tests.map((test) => test.title)),
      ...file.tests.map((test) => test.title),
    ];
    assert.deepStrictEqual(titles, ['adds numbers']);
    assert.deepStrictEqual(model.projects, ['project-a']);
  });

  test('provides CodeLens actions for the minimum supported release', async () => {
    const uri = vscode.Uri.joinPath(fixture.uri, 'tests', 'example.spec.ts');
    await vscode.workspace.openTextDocument(uri);
    await api.discovery.refreshAll();

    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri);
    const titles = new Set((lenses ?? []).map((lens) => lens.command?.title));
    assert.ok(titles.has('$(play) Run File'));
    assert.ok(titles.has('$(play) Run Test'));
    assert.ok(titles.has('$(eye) Inspect Test'));
    assert.ok(titles.has('$(browser) Playwright UI'));
  });

  test('automatically lists tests in Test Explorer on Playwright 1.38', async () => {
    await api.explorer.initialize();
    assert.strictEqual(api.explorer.getChildren()[0].kind, 'workspace');
    assert.strictEqual(api.controls.state.supportsSnapshots, false);
    assert.strictEqual(api.controls.state.supportsSource, false);
    const workspace = api.explorer.getChildren().find((node) => node.kind === 'workspace');
    assert.ok(workspace);
    const folder = api.explorer.getChildren(workspace).find((node) => node.kind === 'folder' && node.label === 'tests');
    assert.ok(folder);
    const file = api.explorer.getChildren(folder).find((node) => node.kind === 'file');
    assert.ok(file);
    const suite = api.explorer.getChildren(file)[0];
    const nodes = suite.kind === 'suite' ? api.explorer.getChildren(suite) : [suite];
    assert.deepStrictEqual(nodes.map((node) => node.label), ['adds numbers']);
    assert.ok(nodes[0].kind === 'test' && !nodes[0].skipped);
  });

  test('executes headed, percentage worker, and retained-trace overrides on Playwright 1.38', async () => {
    const settingsFile = vscode.Uri.joinPath(fixture.uri, '.vscode', 'settings.json');
    const saved = await vscode.workspace.fs.readFile(settingsFile).then((bytes) => bytes, () => undefined);
    const configuration = vscode.workspace.getConfiguration('playwrightCodeLensRunner', fixture.uri);
    const values = { 'companion.headed': true, 'companion.workers': '50%', 'companion.openTraceOnFailure': true,
      'companion.showCliOutput': 'never', 'sidebar.autoFocus': false };
    const previous = Object.keys(values).map((key) => [key, configuration.inspect(key)?.workspaceFolderValue] as const);
    try {
      for (const [key, value] of Object.entries(values)) { await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
      await vscode.commands.executeCommand('playwrightCodeLensRunner.runFile', vscode.Uri.joinPath(fixture.uri, 'tests', 'example.spec.ts'));
      const run = api.runner.latestRun;
      assert.ok(run);
      assert.strictEqual(run.status, 'passed');
      assert.strictEqual(run.total, 1);
      assert.ok(run.args.includes('--headed'));
      assert.strictEqual(run.args[run.args.indexOf('--workers') + 1], '50%');
      assert.strictEqual(run.args[run.args.indexOf('--trace') + 1], 'retain-on-failure');
    } finally {
      for (const [key, value] of previous) { await configuration.update(key, value, vscode.ConfigurationTarget.WorkspaceFolder); }
      if (saved) { await vscode.workspace.fs.writeFile(settingsFile, saved); }
      else {
        await vscode.workspace.fs.delete(settingsFile);
        const directory = vscode.Uri.joinPath(fixture.uri, '.vscode');
        if (!(await vscode.workspace.fs.readDirectory(directory)).length) { await vscode.workspace.fs.delete(directory); }
      }
    }
  });
});
