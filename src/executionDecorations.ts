import * as path from 'path';
import * as vscode from 'vscode';
import { LiveStepState } from './core/companionLive';
import { SETTINGS_NAMESPACE } from './settings';

interface RunSteps {
  running: boolean;
  active: readonly LiveStepState[];
  completed: readonly LiveStepState[];
  invalidFiles: Set<string>;
}

type DecorationWindow = Pick<typeof vscode.window,
  'createTextEditorDecorationType' | 'visibleTextEditors' | 'onDidChangeVisibleTextEditors'>;

export class ExecutionDecorationsManager implements vscode.Disposable {
  private readonly activeDecorationType: vscode.TextEditorDecorationType;
  private readonly completedDecorationType: vscode.TextEditorDecorationType;
  private readonly runs = new Map<string, RunSteps>();
  private readonly disposables: vscode.Disposable[] = [];
  private enabled: boolean;

  constructor(private readonly window: DecorationWindow = vscode.window) {
    this.activeDecorationType = this.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.wordHighlightStrongBackground'),
      borderColor: new vscode.ThemeColor('editor.wordHighlightStrongBorder'),
      after: {
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
        contentText: ' \u2014 ⌛waiting\u2026',
      },
    });

    this.completedDecorationType = this.window.createTextEditorDecorationType({
      isWholeLine: true,
      after: {
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
      },
    });

    this.enabled = vscode.workspace
      .getConfiguration(SETTINGS_NAMESPACE)
      .get<boolean>('executionDecorations.enabled', true);

    this.disposables.push(
      this.activeDecorationType,
      this.completedDecorationType,
      this.window.onDidChangeVisibleTextEditors(() => this.applyDecorations()),
      vscode.workspace.onDidChangeTextDocument((e) => this.handleDocumentChange(e)),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(`${SETTINGS_NAMESPACE}.executionDecorations.enabled`)) {
          this.enabled = vscode.workspace
            .getConfiguration(SETTINGS_NAMESPACE)
            .get<boolean>('executionDecorations.enabled', true);
          if (!this.enabled) {
            for (const run of this.runs.values()) {
              run.active = [];
              run.completed = [];
            }
            this.clearEditors();
          } else {
            this.applyDecorations();
          }
        }
      }),
    );
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  beginRun(runId: string): void {
    for (const [id, run] of this.runs) {
      if (!run.running) { this.runs.delete(id); }
    }
    this.runs.set(runId, { running: true, active: [], completed: [], invalidFiles: new Set() });
    this.applyDecorations();
  }

  updateSteps(runId: string, active: readonly LiveStepState[], completed: readonly LiveStepState[]): void {
    const run = this.runs.get(runId);
    if (!this.enabled || !run) { return; }
    run.active = active;
    run.completed = completed;
    this.applyDecorations();
  }

  finishRun(runId: string): void {
    const run = this.runs.get(runId);
    if (!run) { return; }
    run.running = false;
    run.active = [];
    this.applyDecorations();
  }

  clearAll(): void {
    this.runs.clear();
    this.clearEditors();
  }

  private clearEditors(): void {
    for (const editor of this.window.visibleTextEditors) {
      editor.setDecorations(this.activeDecorationType, []);
      editor.setDecorations(this.completedDecorationType, []);
    }
  }

  private applyDecorations(): void {
    if (!this.enabled) {
      return;
    }

    const activeSteps = new Map<string, LiveStepState>();
    const completedSteps = new Map<string, LiveStepState>();
    for (const run of this.runs.values()) {
      for (const [steps, destination] of [[run.active, activeSteps], [run.completed, completedSteps]] as const) {
        for (const step of steps) {
          const file = path.normalize(step.file);
          if (run.invalidFiles.has(file)) { continue; }
          const key = `${file}:${step.line}`;
          const existing = destination.get(key);
          destination.set(key, existing ? { ...existing, count: existing.count + step.count,
            durationMs: (existing.durationMs ?? 0) + (step.durationMs ?? 0) } : step);
        }
      }
    }

    for (const editor of this.window.visibleTextEditors) {
      const editorFsPath = path.normalize(editor.document.uri.fsPath);

      const activeDecorations: vscode.DecorationOptions[] = [];
      for (const step of activeSteps.values()) {
        if (path.normalize(step.file) === editorFsPath && step.line > 0 && step.line <= editor.document.lineCount) {
          const lineIndex = step.line - 1;
          const range = new vscode.Range(lineIndex, 0, lineIndex, 0);
          activeDecorations.push({ range });
        }
      }

      const completedDecorations: vscode.DecorationOptions[] = [];
      for (const step of completedSteps.values()) {
        if (path.normalize(step.file) === editorFsPath && step.line > 0 && step.line <= editor.document.lineCount) {
          const lineIndex = step.line - 1;
          const range = new vscode.Range(lineIndex, 0, lineIndex, 0);
          const duration = step.durationMs !== undefined ? `${step.durationMs}ms` : '';
          const repeat = step.count > 1 ? ` (ran ${step.count}×)` : '';
          completedDecorations.push({
            range,
            renderOptions: {
              after: {
                contentText: ` \u2014 ${duration}${repeat}`,
              },
            },
          });
        }
      }

      editor.setDecorations(this.activeDecorationType, activeDecorations);
      editor.setDecorations(this.completedDecorationType, completedDecorations);
    }
  }

  private handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
    if (event.contentChanges.length === 0) {
      return;
    }
    const fsPath = path.normalize(event.document.uri.fsPath);
    for (const run of this.runs.values()) { run.invalidFiles.add(fsPath); }
    this.applyDecorations();
  }

  dispose(): void {
    this.clearAll();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }
}
