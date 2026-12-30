import * as path from 'path';

export interface SourceTestIdentity {
  title: string;
  titlePath?: string[];
  file?: string;
  line?: number;
  column?: number;
}

/** Compatibility normalization for summaries written before structured titles. */
export function legacyTitle(title: string): string {
  const parts = title.split(' › ');
  if (parts.length > 1 && /(?:\.[cm]?[jt]sx?$|[/\\])/.test(parts[0])) {
    parts.shift();
  }
  return parts.join(' › ').replace(/(?:\s*\(retry\s*#\d+\))$/gi, '')
    .replace(/(?:\s+@\S+)+$/g, '').trim();
}

// Most source lines contain only a handful of cases. Bound scans for lines
// that generate hundreds or thousands of cases from a single declaration.
const MAX_LINEAR_CASES = 16;

interface SourceLine<T> {
  values: T[];
  exact?: Map<string, T[]>;
  legacy?: Map<string, T[]>;
}

function append<T>(index: Map<string, T[]>, key: string, value: T): void {
  const values = index.get(key);
  if (values) {
    values.push(value);
  } else {
    index.set(key, [value]);
  }
}

// Explorer selections have a structured path. Flatten it only for a legacy lookup.
type SourceQuery = Omit<SourceTestIdentity, 'title'> & { title?: string };

function displayTitle(item: SourceQuery): string {
  return item.title ?? item.titlePath?.join(' › ') ?? '';
}

function exactKey(item: SourceQuery): string {
  return JSON.stringify([item.column, item.titlePath ?? legacyTitle(displayTitle(item))]);
}

/** Indexes source tests independently of project, repetition, and attempt IDs. */
export class SourceTestIndex<T> {
  private readonly files = new Map<string, Map<number | undefined, SourceLine<T>>>();
  private readonly resolvedFiles = new Map<string, string>();

  constructor(private readonly identity: (value: T) => SourceTestIdentity, private readonly cwd: string) {}

  add(value: T): void {
    const item = this.identity(value);
    const file = this.resolveFile(item.file);
    let lines = this.files.get(file);
    if (!lines) {
      lines = new Map();
      this.files.set(file, lines);
    }
    let line = lines.get(item.line);
    if (!line) {
      line = { values: [] };
      lines.set(item.line, line);
    }
    line.values.push(value);
    if (line.exact) { append(line.exact, exactKey(item), value); }
    if (line.legacy) { append(line.legacy, legacyTitle(item.title), value); }
  }

  find(item: SourceQuery): T | undefined {
    const line = this.files.get(this.resolveFile(item.file))?.get(item.line);
    if (!line) { return undefined; }
    if (line.values.length > MAX_LINEAR_CASES) {
      // Build only on demand. New rows can still arrive after the first lookup.
      line.exact ??= this.indexBy(line.values, exactKey);
      const exact = line.exact.get(exactKey(item));
      if (exact?.length === 1) { return exact[0]; }
    } else {
      let exact: T | undefined;
      const legacy = item.titlePath ? undefined : legacyTitle(displayTitle(item));
      for (const value of line.values) {
        const candidate = this.identity(value);
        if (candidate.column !== item.column) { continue; }
        const matches = item.titlePath
          ? candidate.titlePath && sameTitlePath(item.titlePath, candidate.titlePath)
          : !candidate.titlePath && legacy === legacyTitle(candidate.title);
        if (!matches) { continue; }
        if (exact !== undefined) {
          // A duplicate structured identity may still have a unique legacy display title.
          return this.findLegacy(line, item);
        }
        exact = value;
      }
      if (exact !== undefined) { return exact; }
    }
    return this.findLegacy(line, item);
  }

  atLocation(item: SourceTestIdentity): readonly T[] {
    const values = this.files.get(this.resolveFile(item.file))?.get(item.line)?.values;
    if (!values) { return []; }
    if (item.column === undefined) { return values; }
    return values.filter((value) => {
      const column = this.identity(value).column;
      return column === undefined || column === item.column;
    });
  }

  private findLegacy(line: SourceLine<T>, item: SourceQuery): T | undefined {
    const title = displayTitle(item);
    let normalized: string | undefined;
    let candidates = line.values;
    if (candidates.length > MAX_LINEAR_CASES) {
      line.legacy ??= this.indexBy(candidates, (test) => legacyTitle(test.title));
      candidates = line.legacy.get(legacyTitle(title)) ?? [];
    }
    let found: T | undefined;
    for (const value of candidates) {
      const candidate = this.identity(value);
      if (item.column !== undefined && candidate.column !== undefined && item.column !== candidate.column) { continue; }
      if (item.titlePath && candidate.titlePath && !sameTitlePath(item.titlePath, candidate.titlePath)) { continue; }
      if (!line.legacy && candidate.title !== title) {
        normalized ??= legacyTitle(title);
        if (legacyTitle(candidate.title) !== normalized) { continue; }
      }
      if (found !== undefined) { return undefined; }
      found = value;
    }
    return found;
  }

  private indexBy(values: T[], key: (test: SourceTestIdentity) => string): Map<string, T[]> {
    const index = new Map<string, T[]>();
    for (const value of values) { append(index, key(this.identity(value)), value); }
    return index;
  }

  private resolveFile(file: string | undefined): string {
    if (!file) { return ''; }
    let resolved = this.resolvedFiles.get(file);
    if (resolved === undefined) {
      // On Windows a rooted path like /tests/a.ts is absolute but still needs the run's drive.
      resolved = path.resolve(this.cwd, file);
      this.resolvedFiles.set(file, resolved);
    }
    return resolved;
  }
}

export function sameTitlePath(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
