import * as vscode from 'vscode';
import type { CommandDeps } from './commands';
import { CompanionFailure } from './core/companionTypes';
import { EditorTestSelection } from './core/editorSelections';
import { FailedSelectionIndex, failedSelection, groupFailedReruns } from './core/failedReruns';
import { prepareFile } from './core/selectionPreparation';
import { executeRun, regularRunArguments } from './runExecution';
import { selectionStillCurrent, targetById } from './runPreparation';

export async function rerunFailed(deps: CommandDeps, id?: string): Promise<void> {
  const latest = id ? deps.runner.runs.find((run) => run.id === id) : deps.runner.latestRun;
  if (!latest || latest.failures.length === 0) {
    void vscode.window.showInformationMessage('No failed companion CLI tests are available to rerun.');
    return;
  }
  const target = await targetById(deps, latest.targetId);
  if (!target) {
    void vscode.window.showErrorMessage('The Playwright config for the last companion run is no longer available.');
    return;
  }
  const files = new Set(latest.failures.flatMap((failure) => failure.file ? [failure.file] : []));
  const selectedFiles = files.size ? files : new Set(latest.selection.files);
  const savedFiles: string[] = [];
  for (const file of selectedFiles) {
    const document = vscode.workspace.textDocuments.find((document) => document.uri.fsPath === file);
    if (document?.isDirty) {
      if (!(await document.save())) {
        void vscode.window.showInformationMessage('Save the selected failed test files before rerunning.');
        return;
      }
      savedFiles.push(file);
    }
  }
  await deps.discovery.refreshSavedFiles(savedFiles);
  const verifiedFailures: CompanionFailure[] = [];
  const preparedFiles: Pick<EditorTestSelection, 'uri' | 'documentVersion' | 'discoveryRevision'>[] = [];
  const rerunDeclarations: EditorTestSelection[] = [];
  const indexes = new Map<string, FailedSelectionIndex>();
  let discoveredRoot: string | undefined;
  for (const file of files) {
    const uri = vscode.Uri.file(file);
    try {
      await vscode.workspace.fs.stat(uri);
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') { continue; }
      void vscode.window.showErrorMessage(`Could not read failed test file: ${String(error)}`);
      return;
    }
    const prepared = await prepareFile({ file, uri: uri.toString() }, {
      openDocument: () => vscode.workspace.openTextDocument(uri),
      afterSave: () => deps.discovery.refreshSavedFiles([file]),
      resolveTarget: async () => target,
      discover: (target) => deps.discovery.discoverForFile(target, file),
      revision: (target) => deps.discovery.revisionFor(target.id),
    });
    if (prepared.error !== undefined) {
      void vscode.window.showInformationMessage(prepared.error);
      return;
    }
    discoveredRoot ??= prepared.model.rootDir;
    indexes.set(file, new FailedSelectionIndex(prepared.candidates));
    rerunDeclarations.push(...prepared.candidates);
    preparedFiles.push({ uri: uri.toString(), documentVersion: prepared.version, discoveryRevision: prepared.revision });
  }
  let missing = 0;
  const unique = new Map(latest.failures.map((failure) => [JSON.stringify([failure.file, failure.line, failure.column, failure.titlePath ?? failure.title]), failure]));
  for (const failure of unique.values()) {
    if (!failure.file) {
      verifiedFailures.push(failure);
      continue;
    }
    const selection = indexes.get(failure.file)?.resolve(failure) ?? 'missing';
    if (selection === 'missing') { missing++; continue; }
    if (selection === 'ambiguous') {
      void vscode.window.showInformationMessage(`Cannot identify a unique declaration for "${failure.title}". Choose its current test action.`);
      return;
    }
    verifiedFailures.push({ ...failure, titlePath: selection.titlePath,
      line: selection.position.line + 1, column: selection.position.character + 1 });
  }
  if (verifiedFailures.length === 0) {
    void vscode.window.showInformationMessage('No previously failed tests remain available to rerun.');
    return;
  }
  if (missing > 0) {
    void vscode.window.showInformationMessage(`Skipped ${missing} previously failed test(s) whose file or declaration is no longer available.`);
  }
  const rootDir = discoveredRoot ?? deps.discovery.cachedModel(target.id)?.rootDir ?? target.configDir;
  const selection = failedSelection({ ...latest, failures: verifiedFailures }, rootDir);
  const projects = latest.projects.length > 0 ? latest.projects : await deps.projects.getProjects(target);
  const argsFor = regularRunArguments(deps, target, projects);
  if (!argsFor) { return; }
  const initialTests = verifiedFailures.map((f) => ({
    id: `${f.file ?? ''}:${f.line ?? 1}:${f.title}`,
    title: f.title,
    file: f.file,
    line: f.line,
    column: f.column,
    titlePath: f.titlePath,
    status: 'pending' as const,
  }));
  const { groups, ambiguous } = groupFailedReruns(verifiedFailures, rerunDeclarations);
  if (ambiguous) {
    void vscode.window.showInformationMessage(`Cannot isolate failed generated case "${ambiguous.title}": another case has the same flattened title and source location. Run the declaration or narrow its title in the test source.`);
    return;
  }
  const testForFailure = new Map(verifiedFailures.map((failure, index) => [failure, initialTests[index]]));
  const batches = groups.map((failures) => {
    const selection = failedSelection({ ...latest, failures }, rootDir);
    return { selection, args: argsFor(selection),
      initialTests: failures.map(failure => testForFailure.get(failure)!) };
  });
  if (preparedFiles.some((file) => !selectionStillCurrent(deps, target, file))) {
    return;
  }
  await executeRun(deps, target, 'Playwright Rerun Failed', {
    kind: 'rerun-failed', args: argsFor(selection), selection, projects, initialTests, batches,
  });
}
