import * as path from 'path';

export interface RefreshableTarget {
  configDir: string;
  configFile?: string;
}

/**
 * Config changes affect exact matches. Other changes affect the deepest
 * containing directory and any known owners, including external testDirs.
 */
export function targetsForChangedPath<T extends RefreshableTarget>(
  targets: readonly T[],
  fsPath: string,
  configChanged: boolean,
  owners: readonly T[] = [],
): T[] {
  const changed = path.normalize(fsPath);
  if (configChanged) {
    // A rescan picks up new configs. Keep sibling inventories usable while it runs.
    return targets.filter((target) => target.configFile && path.normalize(target.configFile) === changed);
  }

  const containing = targets
    .filter((target) => containsPath(target.configDir, changed))
    .sort((a, b) => b.configDir.length - a.configDir.length);
  const deepest = containing[0]?.configDir.length;
  const selected = deepest === undefined
    ? []
    : containing.filter((target) => target.configDir.length === deepest);
  return [...new Set([...selected, ...owners])];
}

function containsPath(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
