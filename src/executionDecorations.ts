import * as path from 'path';
import * as vscode from 'vscode';
import { LiveStepState } from './core/companionLive';
import { SETTINGS_NAMESPACE } from './settings';

export class ExecutionDecorationsManager implements vscode.Disposable {
  private readonly activeDecorationType: vscode.TextEditorDecorationType;
  private readonly completedDecorationType: vscode.TextEditorDecorationType;
  private activeSteps: readonly LiveStepState[] = [];
  private completedSteps: readonly LiveStepState[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private enabled: boolean;

  constructor() {
    this.activeDecorationType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.wordHighlightStrongBackground'),
      borderColor: new vscode.ThemeColor('editor.wordHighlightStrongBorder'),
      after: {
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
        contentText: ' \u2014 ⌛waiting\u2026',
      },
    });

    this.completedDecorationType = vscode.window.createTextEditorDecorationType({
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
      vscode.window.onDidChangeVisibleTextEditors(() => this.applyDecorations()),
      vscode.workspace.onDidChangeTextDocument((e) => this.handleDocumentChange(e)),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(`${SETTINGS_NAMESPACE}.executionDecorations.enabled`)) {
          this.enabled = vscode.workspace
            .getConfiguration(SETTINGS_NAMESPACE)
            .get<boolean>('executionDecorations.enabled', true);
          if (!this.enabled) {
            this.clearAll();
          } else {
            this.applyDecorations();
          }
        }
      }),
    );
  }

  updateSteps(active: readonly LiveStepState[], completed: readonly LiveStepState[]): void {
    this.activeSteps = active;
    this.completedSteps = completed;
    if (this.enabled) {
      this.applyDecorations();
    }
  }

  clearActive(): void {
    this.activeSteps = [];
    if (!this.enabled) {
      return;
    }
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.activeDecorationType, []);
    }
  }

  clearAll(): void {
    this.activeSteps = [];
    this.completedSteps = [];
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.activeDecorationType, []);
      editor.setDecorations(this.completedDecorationType, []);
    }
  }

  private applyDecorations(): void {
    if (!this.enabled) {
      return;
    }

    for (const editor of vscode.window.visibleTextEditors) {
      const editorFsPath = path.normalize(editor.document.uri.fsPath);

      const activeDecorations: vscode.DecorationOptions[] = [];
      for (const step of this.activeSteps) {
        if (path.normalize(step.file) === editorFsPath && step.line > 0) {
          const lineIndex = step.line - 1;
          const range = new vscode.Range(lineIndex, 0, lineIndex, 0);
          activeDecorations.push({ range });
        }
      }

      const completedDecorations: vscode.DecorationOptions[] = [];
      for (const step of this.completedSteps) {
        if (path.normalize(step.file) === editorFsPath && step.line > 0) {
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
    for (const editor of vscode.window.visibleTextEditors) {
      if (path.normalize(editor.document.uri.fsPath) === fsPath) {
        editor.setDecorations(this.activeDecorationType, []);
        editor.setDecorations(this.completedDecorationType, []);
      }
    }
  }

  dispose(): void {
    this.clearAll();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }
}
