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

/** Indexes source tests independently of project, repetition, and attempt IDs. */
export class SourceTestIndex<T> {
  private readonly exact = new Map<string, T[]>();
  private readonly legacy = new Map<string, T[]>();
  private readonly locations = new Map<string, T[]>();
  private readonly resolvedFiles = new Map<string, string>();

  constructor(private readonly identity: (value: T) => SourceTestIdentity, private readonly cwd: string) {}

  add(value: T): void {
    const item = this.identity(value);
    const locKey = this.locationKey(item);
    this.append(this.exact, this.exactKey(item, locKey), value);
    this.append(this.legacy, this.legacyKey(item, locKey), value);
    this.append(this.locations, locKey, value);
  }

  find(item: SourceTestIdentity): T | undefined {
    const locKey = this.locationKey(item);
    const exact = this.exact.get(this.exactKey(item, locKey));
    if (exact && exact.length === 1) {
      return exact[0];
    }
    const legacyList = this.legacy.get(this.legacyKey(item, locKey));
    if (!legacyList) {
      return undefined;
    }
    const itemColumn = item.column;
    const itemTitlePath = item.titlePath;
    let found: T | undefined;
    for (let i = 0; i < legacyList.length; i++) {
      const candidateValue = legacyList[i];
      const candidate = this.identity(candidateValue);
      if (itemColumn !== undefined && candidate.column !== undefined && itemColumn !== candidate.column) {
        continue;
      }
      if (itemTitlePath && candidate.titlePath) {
        if (!sameTitlePath(itemTitlePath, candidate.titlePath)) {
          continue;
        }
      }
      if (found !== undefined) {
        return undefined;
      }
      found = candidateValue;
    }
    return found;
  }

  atLocation(item: SourceTestIdentity): readonly T[] {
    const values = this.locations.get(this.locationKey(item));
    if (!values) {
      return [];
    }
    if (item.column === undefined) {
      return values;
    }
    const column = item.column;
    return values.filter((value) => {
      const candidateColumn = this.identity(value).column;
      return candidateColumn === undefined || candidateColumn === column;
    });
  }

  private resolveFile(file: string | undefined): string {
    if (!file) {
      return '';
    }
    let resolved = this.resolvedFiles.get(file);
    if (resolved === undefined) {
      resolved = path.isAbsolute(file) ? path.normalize(file) : path.resolve(this.cwd, file);
      this.resolvedFiles.set(file, resolved);
    }
    return resolved;
  }

  private locationKey(item: SourceTestIdentity): string {
    return `${this.resolveFile(item.file)}\0${item.line ?? ''}`;
  }

  private exactKey(item: SourceTestIdentity, locKey: string): string {
    const titlePart = item.titlePath ? `T\0${item.titlePath.join('\x1f')}` : `L\0${legacyTitle(item.title)}`;
    return `${locKey}\0${item.column ?? ''}\0${titlePart}`;
  }

  private legacyKey(item: SourceTestIdentity, locKey: string): string {
    return `${locKey}\0L\0${legacyTitle(item.title)}`;
  }

  private append(map: Map<string, T[]>, key: string, value: T): void {
    const values = map.get(key);
    if (values) {
      values.push(value);
    } else {
      map.set(key, [value]);
    }
  }
}

function sameTitlePath(a: readonly string[], b: readonly string[]): boolean {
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
