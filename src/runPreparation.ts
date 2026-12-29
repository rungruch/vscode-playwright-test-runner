import * as vscode from 'vscode';
import type { CommandDeps } from './commands';
import { EditorTestSelection, editorSelectionsForFile } from './core/editorSelections';
import { prepareSelection } from './core/selectionPreparation';
import { RunTarget } from './runTarget';

export async function currentTargets(deps: CommandDeps): Promise<RunTarget[]> {
  return deps.discovery.currentTargets.length > 0 ? deps.discovery.currentTargets : deps.discovery.refreshTargets();
}

export async function targetById(deps: CommandDeps, id: string): Promise<RunTarget | undefined> {
  return (await currentTargets(deps)).find((target) => target.id === id);
}

export async function selectionAtCursor(deps: CommandDeps): Promise<EditorTestSelection | undefined> {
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

export async function fileSelectionForUri(deps: CommandDeps, uri: vscode.Uri): Promise<EditorTestSelection | undefined> {
  const target = await targetForFile(deps, uri.fsPath);
  if (!target) {
    return undefined;
  }
  return {
    kind: 'file',
    targetId: target.id,
    uri: uri.toString(),
    file: uri.fsPath,
    position: { line: 0, character: 0 },
  };
}

export async function prepareCompanionSelection(
  deps: CommandDeps,
  requested: EditorTestSelection,
) {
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

export function selectionStillCurrent(deps: CommandDeps, target: RunTarget,
  selection: Pick<EditorTestSelection, 'uri' | 'documentVersion' | 'discoveryRevision'>): boolean {
  const document = vscode.workspace.textDocuments.find((document) => document.uri.toString() === selection.uri);
  const current = document && !document.isDirty && document.version === selection.documentVersion
    && deps.discovery.revisionFor(target.id) === selection.discoveryRevision;
  if (!current) {
    void vscode.window.showInformationMessage('The test or its configuration changed while preparing the run. Choose the action again.');
  }
  return Boolean(current);
}

export async function targetForFile(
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

export function isEditorSelection(value: unknown): value is EditorTestSelection {
  return Boolean(
    value
    && typeof value === 'object'
    && 'kind' in value
    && 'targetId' in value
    && 'position' in value,
  );
}

export function isUri(value: unknown): value is vscode.Uri {
  return Boolean(value && typeof value === 'object' && 'scheme' in value && 'fsPath' in value);
}
