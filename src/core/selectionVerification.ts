import * as path from 'path';
import { EditorTestSelection } from './editorSelections';

/** Reconciles a source declaration without ever widening it to its entire file. */
export function verifyEditorSelection(selection: EditorTestSelection, candidates: readonly EditorTestSelection[]): EditorTestSelection | undefined {
  const file = path.normalize(selection.file);
  const scoped = candidates.filter((candidate) => candidate.kind === selection.kind
    && (candidate.file === selection.file || path.normalize(candidate.file) === file));
  if (selection.kind === 'file') {
    return scoped[0];
  }
  const titles = selection.titlePaths ?? (selection.titlePath ? [selection.titlePath] : []);
  const requested = titles.map((title) => JSON.stringify(title));
  const matchesTitle = (candidate: EditorTestSelection) => {
    if (!requested.length) { return false; }
    const paths = candidate.titlePaths ?? (candidate.titlePath ? [candidate.titlePath] : []);
    if (requested.length === 1) {
      return paths.some((title) => JSON.stringify(title) === requested[0]);
    }
    // Preserve title boundaries and subset matching for generated cases.
    const available = new Set(paths.map((title) => JSON.stringify(title)));
    return requested.every((key) => available.has(key));
  };
  const onLine = scoped.filter((candidate) => candidate.position.line === selection.position.line);
  const atLocation = onLine.filter((candidate) => candidate.columnMissing
    ? selection.discoverySource === 'ast' && selection.declarationsOnLine === 1 && onLine.length === 1
    : candidate.position.character === selection.position.character);
  const matchingLocation = atLocation.filter((candidate) => selection.discoverySource === 'ast' || matchesTitle(candidate));
  const matches = matchingLocation.length === 1 ? matchingLocation : scoped.filter((candidate) => matchesTitle(candidate)
    && !(selection.discoverySource === 'ast' && candidate.columnMissing && selection.declarationsOnLine !== 1));
  const candidate = matches.length === 1 ? matches[0] : undefined;
  if (!candidate) {
    return undefined;
  }
  // A one-case picker payload must retain its exact case after reconciliation.
  return selection.titlePaths?.length === 1 && matchesTitle(candidate)
    ? { ...candidate, titlePath: titles[0], titlePaths: titles, fullTitle: titles[0].join(' ') }
    : candidate;
}
