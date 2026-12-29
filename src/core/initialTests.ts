import { EditorTestSelection } from './editorSelections';
import { CompanionTestItem } from './companionTypes';

/** Seed progress from the same CLI inventory used to verify this selection. */
export function initialTestsForSelection(
  candidates: readonly EditorTestSelection[],
  selection: EditorTestSelection,
): CompanionTestItem[] | undefined {
  const tests: CompanionTestItem[] = [];
  // Verification has already narrowed a picked case to exactly one title path.
  const declarations = selection.kind === 'test' ? [selection] : candidates;
  const suites = selection.kind === 'suite' ? selection.titlePaths ?? [selection.titlePath ?? []] : undefined;
  for (const declaration of declarations) {
    if (declaration.kind !== 'test') { continue; }
    const { file, position } = declaration;
    const line = position.line + 1;
    const column = position.character + 1;
    for (const titlePath of declaration.titlePaths ?? [declaration.titlePath ?? []]) {
      if (suites && !suites.some((suite) => suite.every((part, i) => titlePath[i] === part))) { continue; }
      tests.push({
        id: JSON.stringify([file, line, column, titlePath]),
        title: titlePath.length ? titlePath.join(' › ') : declaration.fullTitle ?? 'Playwright test',
        file, line, column, titlePath, status: 'pending',
      });
    }
  }
  return tests.length ? tests : undefined;
}
