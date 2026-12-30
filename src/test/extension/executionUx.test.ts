import * as assert from 'assert';
import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import { CompanionCliRunner } from '../../companionRunner';
import { CompanionOutput } from '../../companionOutput';
import { CompanionCliRunRequest, CompanionRunSummary } from '../../core/companionTypes';
import { LiveStepState } from '../../core/companionLive';
import { ExecutionDecorationsManager } from '../../executionDecorations';
import { RunTarget } from '../../runTarget';
import { createTerminalLinkProvider } from '../../terminalLinkProvider';

suite('companion execution UX regressions', () => {
  test('routes read-only output links through their originating target and report session', async () => {
    const target = testTarget();
    target.env = { LINK_ENV: 'original' };
    target.cwd = path.join(os.tmpdir(), 'nested package');
    const source = { creationOptions: { pty: {} }, show: () => undefined, dispose: () => undefined,
      sendText: () => { assert.fail('read-only terminals must never receive commands'); } } as unknown as vscode.Terminal;
    const run = { id: 'links', targetId: target.id, kind: 'companion-run', status: 'passed', startedAt: 1,
      cwd: target.cwd } as CompanionRunSummary;
    const output = new CompanionOutput(() => source, () => target);
    output.show(run);
    const launched: Array<{ target: RunTarget; args: string[] }> = [];
    const reports: Array<{ target: RunTarget; report?: string }> = [];
    const provider = createTerminalLinkProvider({ launch: (target, report) => { reports.push({ target, report }); } },
      (target, _name, args) => {
        launched.push({ target, args });
        return { show: () => undefined } as unknown as vscode.Terminal;
      });
    try {
      for (const line of ['npx playwright show-trace "my traces/a.zip"', 'npx playwright install chromium',
        'npx playwright show-report "my reports"', 'npx playwright test one.spec.ts']) {
        const links = await provider.provideTerminalLinks({ terminal: source, line }, new vscode.CancellationTokenSource().token);
        assert.strictEqual(links?.length, 1);
        await provider.handleTerminalLink(links![0]);
      }
      assert.deepStrictEqual(launched.map(link => link.args), [
        ['show-trace', 'my traces/a.zip'], ['install', 'chromium'], ['test', 'one.spec.ts'],
      ]);
      assert.ok(launched.every(link => link.target === target));
      assert.deepStrictEqual(reports, [{ target, report: 'my reports' }]);
      const sent: string[] = [];
      const shell = { creationOptions: {}, sendText: (text: string) => sent.push(text) } as unknown as vscode.Terminal;
      const links = await provider.provideTerminalLinks({ terminal: shell, line: 'npx playwright show-report' },
        new vscode.CancellationTokenSource().token);
      await provider.handleTerminalLink(links![0]);
      assert.deepStrictEqual(sent, ['npx playwright show-report']);
    } finally { output.dispose(); }
  });

  test('isolates concurrent decorations and invalidates edited files across future updates and tab changes', async () => {
    const configuration = vscode.workspace.getConfiguration('playwrightCodeLensRunner');
    const saved = configuration.inspect<boolean>('executionDecorations.enabled')?.globalValue;
    await configuration.update('executionDecorations.enabled', true, vscode.ConfigurationTarget.Global);
    const document = await vscode.workspace.openTextDocument({ content: 'first\nsecond\nthird', language: 'typescript' });
    const other = await vscode.workspace.openTextDocument({ content: 'unrelated', language: 'typescript' });
    const insertLine = async (doc: vscode.TextDocument) => {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, new vscode.Position(0, 0), 'inserted\n');
      assert.ok(await vscode.workspace.applyEdit(edit));
    };
    const visible = new vscode.EventEmitter<readonly vscode.TextEditor[]>();
    const decorations = new Map<string, readonly vscode.DecorationOptions[]>();
    let writes = 0;
    const editor = { document, setDecorations: (type: vscode.TextEditorDecorationType, values: vscode.DecorationOptions[]) => {
      writes++;
      decorations.set(type.key, values);
    } } as unknown as vscode.TextEditor;
    let otherWrites = 0;
    const otherEditor = { document: other, setDecorations: (_type: vscode.TextEditorDecorationType, values: vscode.DecorationOptions[]) => {
      otherWrites++;
      assert.strictEqual(values.length, 0, 'steps received after editing must stay hidden');
    } } as unknown as vscode.TextEditor;
    let nextType = 0;
    const manager = new ExecutionDecorationsManager({ visibleTextEditors: [editor, otherEditor],
      onDidChangeVisibleTextEditors: visible.event,
      createTextEditorDecorationType: () => ({ key: String(nextType++), dispose: () => undefined }) as vscode.TextEditorDecorationType,
    });
    const first: LiveStepState = { file: document.uri.fsPath, line: 1, count: 1 };
    const second: LiveStepState = { ...first, line: 2 };
    try {
      await insertLine(other);
      assert.strictEqual(writes + otherWrites, 0, 'idle edits do not touch the editors');
      manager.beginRun('first');
      manager.updateSteps('first', [first], []);
      const before = writes + otherWrites;
      await insertLine(other);
      assert.strictEqual(writes + otherWrites, before, 'unrelated edits do not repaint live steps');
      manager.updateSteps('first', [first, { ...first, file: other.uri.fsPath }], []);
      manager.beginRun('second');
      manager.updateSteps('second', [second], []);
      assert.strictEqual(decorations.get('0')?.length, 2);
      manager.updateSteps('first', [], [{ ...first, durationMs: 42 }]);
      manager.finishRun('first');
      assert.strictEqual(decorations.get('0')?.[0].range.start.line, 1, 'another run remains active');
      assert.strictEqual(decorations.get('1')?.length, 1);
      const unchanged = otherWrites;
      await insertLine(document);
      assert.strictEqual(otherWrites, unchanged, 'only clear the edited file');
      const cleared = writes;
      await insertLine(document);
      assert.strictEqual(writes, cleared, 'clear stale lines just once');
      manager.updateSteps('second', [second], [{ ...second, durationMs: 10 }]);
      visible.fire([editor]);
      assert.strictEqual(decorations.get('0')?.length, 0);
      assert.strictEqual(decorations.get('1')?.length, 0, 'old lines must not reappear after editing');
      manager.beginRun('fresh');
      manager.updateSteps('fresh', [first], []);
      assert.strictEqual(decorations.get('0')?.length, 1, 'a new run can decorate the edited source');
    } finally {
      manager.dispose();
      visible.dispose();
      await configuration.update('executionDecorations.enabled', saved, vscode.ConfigurationTarget.Global);
    }
  });

  test('batches burst step events and flushes final timings without publishing step-only test results', async () => {
    const updates: Array<{ id: string; completed: readonly LiveStepState[] }> = [];
    const finishes: string[] = [];
    const decorations = { isEnabled: true, beginRun: () => undefined,
      updateSteps: (id: string, _active: readonly LiveStepState[], completed: readonly LiveStepState[]) => {
        updates.push({ id, completed });
      }, finishRun: (id: string) => finishes.push(id) } as unknown as ExecutionDecorationsManager;
    const runner = new CompanionCliRunner(testContext(), decorations);
    const statuses: CompanionRunSummary[] = [];
    const subscription = runner.onDidChange(run => { if (run) { statuses.push(run); } });
    try {
      const result = await runner.run(testTarget(), stepRequest(300));
      assert.ok(updates.length > 0 && updates.length <= 4, `burst was batched: ${updates.length} updates`);
      assert.strictEqual(updates.at(-1)?.completed[0].durationMs, 100);
      assert.ok(updates.every(update => update.id === result.id));
      assert.deepStrictEqual(finishes, [result.id]);
      // The timer may publish plan, testBegin or testEnd separately before the process exits.
      // Step-only events must never publish the same run/test state again.
      const states = statuses.map(run => `${run.status}/${run.tests?.[0]?.status ?? 'unplanned'}`);
      assert.strictEqual(states[0], 'running/unplanned');
      assert.strictEqual(states.at(-1), 'passed/passed');
      assert.deepStrictEqual(states, [...new Set(states)], 'step-only events must not rebuild results');
      assert.ok(!result.output?.includes('\u001ePLAYWRIGHT_CODELENS_EVENT:'), 'step protocol stays out of the terminal');
      assert.ok(result.output?.includes('collectSteps=1'));
    } finally { subscription.dispose(); runner.dispose(); }
    const disabled = new CompanionCliRunner(testContext(), { ...decorations, isEnabled: false } as ExecutionDecorationsManager);
    try {
      const result = await disabled.run(testTarget(), stepRequest(0));
      assert.ok(result.output?.includes('collectSteps=0'));
    } finally { disabled.dispose(); }
  });
});

function testTarget(): RunTarget {
  return { id: 'execution-ux', cwd: os.tmpdir(), configDir: os.tmpdir(),
    workspaceFolder: { name: 'execution-ux', index: 0, uri: vscode.Uri.file(os.tmpdir()) },
    cli: { executable: process.execPath, argsPrefix: [], source: 'explicit' }, env: {}, runOptions: [] };
}

function testContext(): vscode.ExtensionContext {
  return { asAbsolutePath: (file: string) => path.resolve(file),
    workspaceState: { get: () => undefined, update: async () => undefined } } as unknown as vscode.ExtensionContext;
}

function stepRequest(delay: number): CompanionCliRunRequest {
  const script = `
    const test = { id: 'one', title: 'one', file: '/tmp/one.spec.ts', line: 1 };
    const emit = event => process.stdout.write('\\u001ePLAYWRIGHT_CODELENS_EVENT:' + JSON.stringify({version: 1, runId: process.env.PLAYWRIGHT_CODELENS_RUN_ID, ...event}) + '\\n');
    emit({type: 'plan', total: 1, tests: [test]});
    emit({type: 'testBegin', test, retry: 0, workerIndex: 0});
    process.stdout.write('collectSteps=' + process.env.PLAYWRIGHT_CODELENS_STEPS + '\\n');
    if (process.env.PLAYWRIGHT_CODELENS_STEPS === '1') {
      for (let i = 0; i < 100; i++) {
        emit({type: 'stepBegin', testId: 'one', stepId: 'one:' + i, title: 'click', category: 'pw:api', location: {file: test.file, line: 1}});
        emit({type: 'stepEnd', testId: 'one', stepId: 'one:' + i, durationMs: 1});
      }
    }
    setTimeout(() => emit({type: 'testEnd', test, retry: 0, workerIndex: 0, status: 'passed', outcome: 'expected', durationMs: 1, willRetry: false}), ${delay});
  `;
  return { kind: 'companion-run', targetId: 'execution-ux', cwd: os.tmpdir(), args: ['-e', script, '--'],
    env: {}, projects: [], selection: { files: [], titleFilters: [] } };
}
