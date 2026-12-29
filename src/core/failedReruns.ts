import * as path from 'path';
import { CompanionFailure, CompanionRunSummary } from './companionTypes';
import { EditorTestSelection } from './editorSelections';
import { legacyTitle } from './testIdentity';
import { verifyEditorSelection } from './selectionVerification';
import { fullTitleFilter, RunSelection } from './runArguments';

function locationKey(file?: string, line?: number, column?: number): string {
  return JSON.stringify([file && path.normalize(file), line, column]);
}

/** Ordinary declarations can share one invocation; generated declarations need separate greps. */
export function groupFailedReruns(failures: CompanionFailure[], declarations: EditorTestSelection[]): {
  groups: CompanionFailure[][];
  ambiguous?: CompanionFailure;
} {
  // Global diagnostics are reproduced by the selected test scopes. Giving
  // them a separate invocation would rerun the original scope a second time.
  if (failures.some(failure => failure.file)) {
    failures = failures.filter(failure => failure.file);
  }
  const cases = new Map(declarations.filter(declaration => declaration.kind === 'test').map(declaration => [
    locationKey(declaration.file, declaration.position.line + 1, declaration.position.character + 1),
    declaration.titlePaths ?? (declaration.titlePath ? [declaration.titlePath] : []),
  ]));
  const selected = new Map<string, Set<string>>();
  for (const failure of failures) {
    const key = locationKey(failure.file, failure.line, failure.column);
    const titles = selected.get(key) ?? new Set<string>();
    titles.add(JSON.stringify(failure.titlePath));
    selected.set(key, titles);
  }
  const unselected = new Map<string, Set<string>>();
  for (const [key, titles] of selected) {
    const omitted = (cases.get(key) ?? []).filter((path) => !titles.has(JSON.stringify(path)));
    unselected.set(key, new Set(omitted.map((path) => path.join(' '))));
  }
  const groups = new Map<string, CompanionFailure[]>();
  for (const failure of failures) {
    const key = locationKey(failure.file, failure.line, failure.column);
    const available = cases.get(key) ?? [];
    const flattened = failure.titlePath?.join(' ');
    if (flattened !== undefined && unselected.get(key)?.has(flattened)) {
      // CLI grep sees flattened titles. It cannot distinguish these cases,
      // even when a file:line:column filter is supplied.
      return { groups: [], ambiguous: failure };
    }
    const groupKey = available.length === 1 ? 'ordinary' : key;
    const group = groups.get(groupKey) ?? [];
    group.push(failure);
    groups.set(groupKey, group);
  }
  return { groups: [...groups.values()] };
}

/** Index only the declarations in one verified file. Keep duplicate titles for location checks. */
export class FailedSelectionIndex {
  private readonly byTitle = new Map<string, EditorTestSelection[]>();

  constructor(candidates: EditorTestSelection[]) {
    for (const candidate of candidates) {
      if (candidate.kind !== 'test') { continue; }
      for (const title of candidate.titlePaths ?? (candidate.titlePath ? [candidate.titlePath] : [])) {
        const key = JSON.stringify(title);
        const declarations = this.byTitle.get(key) ?? [];
        declarations.push(candidate.titlePaths ? { ...candidate, titlePath: title, titlePaths: [title] } : candidate);
        this.byTitle.set(key, declarations);
      }
    }
  }

  resolve(failure: CompanionFailure): EditorTestSelection | 'missing' | 'ambiguous' {
    const titlePath = failure.titlePath ?? legacyTitle(failure.title).split(' › ');
    const declarations = this.byTitle.get(JSON.stringify(titlePath));
    if (!declarations?.length) { return 'missing'; }
    return verifyEditorSelection({
      kind: 'test', targetId: declarations[0].targetId, uri: declarations[0].uri, file: failure.file!,
      position: { line: Math.max(0, (failure.line ?? 1) - 1), character: Math.max(0, (failure.column ?? 1) - 1) },
      titlePath, titlePaths: [titlePath],
    }, declarations) ?? 'ambiguous';
  }
}

export function failedSelection(run: CompanionRunSummary, rootDir?: string): RunSelection {
  const files = [...new Set(run.failures.flatMap((failure) => failure.file ? [failure.file] : []))];
  const effectiveFiles = files.length > 0 ? files : run.selection.files;
  const filters = run.failures.flatMap((failure) => (
    failure.file && failure.titlePath && failure.titlePath.length > 0
      ? [fullTitleFilter(failure.titlePath, failure.file, rootDir)]
      : []
  ));
  return {
    files: effectiveFiles,
    titleFilters: filters.length > 0 ? filters : run.selection.titleFilters,
    line: files.length === 0 ? run.selection.line : undefined,
    locations: run.failures.every((failure) => failure.file && failure.line)
      ? run.failures.map((failure) => ({ file: failure.file!, line: failure.line!, column: failure.column }))
      : files.length === 0 ? run.selection.locations : undefined,
  };
}
