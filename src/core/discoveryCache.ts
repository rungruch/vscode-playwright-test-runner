import * as path from 'path';
import { DiscoveredConfig, DiscoveredFile } from './model';

export interface DiscoveryDiagnostics {
  targetId: string;
  startedAt: number;
  durationMs: number;
  cwd: string;
  configFile?: string;
  cliVersion?: string;
  projects: string[];
  commandPreview: string;
  scopeFile?: string;
  error?: string;
}

export class DiscoveryCache {
  readonly inventories = new Map<string, DiscoveredConfig>();
  readonly files = new Map<string, DiscoveredConfig>();
  readonly versions = new Map<string, string>();
  readonly unsupported = new Map<string, string>();
  readonly cliErrors = new Map<string, string>();
  readonly projectMetadata = new Map<string, string[]>();
  private readonly errors = new Map<string, string>();
  private readonly diagnostics = new Map<string, DiscoveryDiagnostics>();
  private readonly latestDiagnosticKeys = new Map<string, string>();
  private readonly fileAccess = new Set<string>();

  model(targetId: string, file?: string): DiscoveredConfig | undefined {
    if (!file) { return this.inventories.get(targetId); }
    const key = discoveryKey(targetId, file);
    this.touchFile(key);
    return this.files.get(key);
  }

  store(targetId: string, file: string | undefined, model: DiscoveredConfig, error?: string): void {
    this.projectMetadata.set(targetId, model.projects);
    const key = discoveryKey(targetId, file);
    (file ? this.files : this.inventories).set(key, model);
    if (file) { this.touchFile(key); }
    if (error) { this.errors.set(key, error); } else { this.errors.delete(key); }
  }

  recordError(targetId: string, file: string | undefined, error: string): void {
    this.errors.set(discoveryKey(targetId, file), error);
  }

  // Scoped discovery may still succeed after a full-inventory error.
  hasFailure(targetId: string, file?: string): boolean {
    return this.cliErrors.has(targetId) || this.unsupported.has(targetId) || this.errors.has(discoveryKey(targetId, file));
  }

  errorFor(targetId: string, file?: string): string | undefined {
    const targetError = this.cliErrors.get(targetId) ?? this.unsupported.get(targetId) ?? this.errors.get(targetId);
    return file ? this.errors.get(discoveryKey(targetId, file)) ?? targetError : targetError;
  }

  record(targetId: string, file: string | undefined, diagnostic: DiscoveryDiagnostics): void {
    const key = discoveryKey(targetId, file);
    this.diagnostics.set(key, diagnostic);
    this.latestDiagnosticKeys.set(targetId, key);
    if (file) { this.touchFile(key); }
  }

  diagnosticsFor(targetId: string, scopeFile?: string): DiscoveryDiagnostics | undefined {
    if (scopeFile) {
      return this.diagnostics.get(discoveryKey(targetId, scopeFile));
    }
    return this.diagnostics.get(targetId)
      ?? this.diagnostics.get(this.latestDiagnosticKeys.get(targetId) ?? '');
  }

  *targetIds(): Iterable<string> {
    yield* this.inventories.keys();
    yield* this.versions.keys();
    yield* this.projectMetadata.keys();
    yield* this.unsupported.keys();
    yield* this.cliErrors.keys();
    yield* this.latestDiagnosticKeys.keys();
    for (const map of [this.files, this.errors, this.diagnostics]) {
      for (const key of map.keys()) { yield targetIdFromDiscoveryKey(key); }
    }
  }

  invalidate(targetId: string, clearCli: boolean): void {
    this.inventories.delete(targetId);
    this.latestDiagnosticKeys.delete(targetId);
    if (clearCli) {
      this.cliErrors.delete(targetId);
      this.unsupported.delete(targetId);
      this.versions.delete(targetId);
      this.projectMetadata.delete(targetId);
    }
    for (const map of [this.fileAccess, this.files, this.errors, this.diagnostics]) {
      for (const key of map.keys()) {
        if (targetIdFromDiscoveryKey(key) === targetId) { map.delete(key); }
      }
    }
  }

  /** Hide the stale inventory while keeping other files from the same config warm. */
  invalidateFile(targetId: string, file: string): void {
    this.inventories.delete(targetId);
    this.latestDiagnosticKeys.delete(targetId);
    this.diagnostics.delete(targetId);
    this.errors.delete(targetId);
    this.dropFile(discoveryKey(targetId, file));
  }

  private dropFile(key: string): void {
    this.fileAccess.delete(key);
    this.files.delete(key);
    this.errors.delete(key);
    this.diagnostics.delete(key);
  }

  private touchFile(key: string): void {
    if (this.files.has(key) || this.errors.has(key) || this.diagnostics.has(key)) {
      this.fileAccess.delete(key);
      this.fileAccess.add(key);
    }
  }

  trim(targetId: string, open: ReadonlySet<string>): void {
    const inactive = [...this.fileAccess].filter((key) => (
      targetIdFromDiscoveryKey(key) === targetId && !open.has(key.slice(key.indexOf('\0') + 1))
    ));
    for (const key of inactive.slice(0, Math.max(0, inactive.length - 128))) {
      this.dropFile(key);
    }
  }
}

export function discoveryKey(targetId: string, scopeFile?: string): string {
  return scopeFile ? `${targetId}\0${path.normalize(scopeFile)}` : targetId;
}

export function targetIdFromDiscoveryKey(key: string): string {
  const separator = key.indexOf('\0');
  return separator === -1 ? key : key.slice(0, separator);
}

const modelFiles = new WeakMap<DiscoveredConfig, Map<string, DiscoveredFile>>();

function indexedFile(model: DiscoveredConfig, normalizedFile: string): DiscoveredFile | undefined {
  let files = modelFiles.get(model);
  if (!files) {
    files = new Map(model.files.map((file) => [path.normalize(file.file), file]));
    modelFiles.set(model, files);
  }
  return files.get(normalizedFile);
}

export function modelContainsFile(model: DiscoveredConfig | undefined, normalizedFile: string): boolean {
  return Boolean(model && indexedFile(model, normalizedFile));
}

export function scopeInventory(model: DiscoveredConfig, file: string): DiscoveredConfig {
  const entry = indexedFile(model, path.normalize(file));
  return { ...model, files: entry ? [entry] : [] };
}

/** Only an unambiguous, successful file report can replace part of a complete inventory. */
export function patchInventory(base: DiscoveredConfig, file: string, report: DiscoveredConfig): DiscoveredConfig | undefined {
  const previous = indexedFile(base, file);
  if (!previous || base.errors.length || report.errors.length || report.id !== base.id || report.rootDir !== base.rootDir
    || report.files.length > 1 || report.files.some((entry) => entry.file !== file)
    || JSON.stringify(report.projects) !== JSON.stringify(base.projects)
    || JSON.stringify(report.testDirs) !== JSON.stringify(base.testDirs)) {
    return undefined;
  }
  // Keep old snapshots (and their lookup indexes) immutable. An empty report removes the file.
  const files = base.files.slice();
  files.splice(files.indexOf(previous), 1, ...report.files);
  return { ...base, files };
}
