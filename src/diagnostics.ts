import * as vscode from 'vscode';
import { stripAnsi, stripBabelFrame } from './core/discoveryParser';
import { DiscoveredConfig, DiscoveredError } from './core/model';
import { RunTarget } from './runTarget';

export class PlaywrightDiagnosticsManager implements vscode.Disposable {
  private readonly collection: vscode.DiagnosticCollection;
  private readonly disposables: vscode.Disposable[] = [];
  /** Target ID -> Set of normalized file paths with diagnostics */
  private readonly targetFiles = new Map<string, Set<string>>();

  constructor(collectionName = 'playwright') {
    this.collection = vscode.languages.createDiagnosticCollection(collectionName);
    this.disposables.push(
      this.collection,
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.scheme === 'file') {
          // Clear squigglies when editing begins so stale error ranges don't persist
          this.collection.delete(event.document.uri);
        }
      }),
    );
  }

  /**
   * Updates diagnostics after a discovery pass.
   */
  updateFromDiscovery(target: RunTarget, model?: DiscoveredConfig, _error?: string, scopeFile?: string): void {
    if (scopeFile) {
      const scopeUri = vscode.Uri.file(scopeFile);
      this.collection.delete(scopeUri);
      this.targetFiles.get(target.id)?.delete(scopeFile);
    }

    if (!model) {
      return;
    }

    // Collect structured errors by file
    const fileDiagnostics = new Map<string, vscode.Diagnostic[]>();
    for (const err of model.structuredErrors ?? []) {
      if (!err.location?.file) {
        continue;
      }
      const file = err.location.file;
      const diag = this.toDiagnostic(err);
      const existing = fileDiagnostics.get(file);
      if (existing) {
        existing.push(diag);
      } else {
        fileDiagnostics.set(file, [diag]);
      }
    }

    // Clear previous diagnostics for this target that are no longer present
    const previousFiles = this.targetFiles.get(target.id) ?? new Set<string>();
    for (const prevFile of previousFiles) {
      if (!fileDiagnostics.has(prevFile) && (!scopeFile || prevFile === scopeFile)) {
        this.collection.delete(vscode.Uri.file(prevFile));
        previousFiles.delete(prevFile);
      }
    }

    // Set new diagnostics
    for (const [file, diags] of fileDiagnostics) {
      this.collection.set(vscode.Uri.file(file), diags);
      previousFiles.add(file);
    }
    this.targetFiles.set(target.id, previousFiles);
  }

  clearForTarget(targetId: string): void {
    const files = this.targetFiles.get(targetId);
    if (files) {
      for (const file of files) {
        this.collection.delete(vscode.Uri.file(file));
      }
      this.targetFiles.delete(targetId);
    }
  }

  clearForFile(fileUri: vscode.Uri): void {
    this.collection.delete(fileUri);
    for (const files of this.targetFiles.values()) {
      files.delete(fileUri.fsPath);
    }
  }

  clearAll(): void {
    this.collection.clear();
    this.targetFiles.clear();
  }

  private toDiagnostic(error: DiscoveredError): vscode.Diagnostic {
    const line = Math.max(0, (error.location?.line ?? 1) - 1);
    const col = Math.max(0, (error.location?.column ?? 1) - 1);
    const start = new vscode.Position(line, col);
    const end = new vscode.Position(line + 1, 0);
    const message = stripBabelFrame(stripAnsi(error.message));
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(start, end),
      message,
      vscode.DiagnosticSeverity.Error,
    );
    diagnostic.source = 'playwright';
    return diagnostic;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.targetFiles.clear();
  }
}
