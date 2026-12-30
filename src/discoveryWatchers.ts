import * as path from 'path';
import * as vscode from 'vscode';
import { isConfigFile, isTestFile, PLAYWRIGHT_CONFIG_GLOB } from './configDiscovery';
import { containsPath } from './core/discoveryPolicy';
import { DiscoveredConfig } from './core/model';
import { RunTarget } from './runTarget';
import { SETTINGS_NAMESPACE, Settings } from './settings';

const DISCOVERY_CONFIGURATION_KEYS = [
  'configFiles',
  'cli.executable',
  'cli.arguments',
  'workingDirectory',
  'runOptions',
  'environment',
  'discovery.watchPatterns',
] as const;

interface WatchCallbacks {
  targets(): readonly RunTarget[];
  subscribed(): boolean;
  refresh(file: string, rescan?: boolean, broad?: boolean, owners?: readonly string[]): void;
  reset(): void;
  closed(): void;
}

/** Own the lifetime of workspace, config, dependency and inventory watchers. */
export class DiscoveryWatchers implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly testWatcherDisposables: vscode.Disposable[] = [];
  private readonly targetConfigWatcherDisposables: vscode.Disposable[] = [];
  private readonly inventoryRoots = new Map<string, readonly string[]>();
  private readonly inventoryWatchers = new Map<string, vscode.FileSystemWatcher>();
  private disposed = false;

  constructor(private readonly callbacks: WatchCallbacks) {
    const configWatcher = vscode.workspace.createFileSystemWatcher(PLAYWRIGHT_CONFIG_GLOB);
    const packageWatcher = vscode.workspace.createFileSystemWatcher(
      '**/{package.json,package-lock.json,npm-shrinkwrap.json,pnpm-lock.yaml,yarn.lock,bun.lock,bun.lockb,.pnp.cjs,.pnp.loader.mjs}',
    );
    const packageChanged = (uri: vscode.Uri) => {
      if (!uri.fsPath.split(path.sep).some((part) => part === 'node_modules' || part === '.git')) {
        this.callbacks.refresh(uri.fsPath, true, true);
      }
    };
    this.disposables.push(
      configWatcher,
      packageWatcher,
      packageWatcher.onDidCreate(packageChanged),
      packageWatcher.onDidChange(packageChanged),
      packageWatcher.onDidDelete(packageChanged),
      vscode.workspace.onDidCloseTextDocument(() => callbacks.closed()),
      configWatcher.onDidCreate((uri) => this.callbacks.refresh(uri.fsPath, true)),
      configWatcher.onDidChange((uri) => this.callbacks.refresh(uri.fsPath, true)),
      configWatcher.onDidDelete((uri) => this.callbacks.refresh(uri.fsPath, true)),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.scheme !== 'file') {
          return;
        }
        const configChanged = isConfigFile(doc.uri.fsPath)
          || this.callbacks.targets().some((target) => target.configFile === doc.uri.fsPath);
        const configuredTest = vscode.languages.match(
          { scheme: 'file', pattern: new Settings(doc.uri).codeLensPattern },
          doc,
        ) > 0;
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        const dependencyChanged = folder && new Settings(doc.uri).discoveryWatchPatterns.some((pattern) =>
          vscode.languages.match({ scheme: 'file', pattern: new vscode.RelativePattern(folder, pattern) }, doc) > 0);
        if (configChanged) {
          this.callbacks.refresh(doc.uri.fsPath, true, Boolean(dependencyChanged));
        } else if (dependencyChanged) {
          this.callbacks.refresh(doc.uri.fsPath, false, true);
        } else if (isTestFile(doc.uri.fsPath) || configuredTest) {
          this.callbacks.refresh(doc.uri.fsPath);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.rebuildTestWatchers();
        callbacks.reset();
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${SETTINGS_NAMESPACE}.codeLens.pattern`)
          || event.affectsConfiguration(`${SETTINGS_NAMESPACE}.discovery.watchPatterns`)) {
          this.rebuildTestWatchers();
        }
        if (!DISCOVERY_CONFIGURATION_KEYS.some((key) => event.affectsConfiguration(`${SETTINGS_NAMESPACE}.${key}`))) {
          return;
        }
        callbacks.reset();
      }),
    );
    this.rebuildTestWatchers();
  }

  updateTargets(): void {
    const active = new Set(this.callbacks.targets().map((target) => target.id));
    for (const id of this.inventoryRoots.keys()) {
      if (!active.has(id)) { this.inventoryRoots.delete(id); }
    }
    this.rebuildInventoryWatchers();
    this.rebuildTargetConfigWatchers();
  }

  updateInventory(targetId: string, model: DiscoveredConfig, partial: boolean): void {
    // A failed report may omit directories we still need to watch for repairs.
    const roots = new Set([model.rootDir, ...model.testDirs ?? [], ...model.files.map((file) => path.dirname(file.file))]);
    if (partial) {
      for (const root of this.inventoryRoots.get(targetId) ?? []) { roots.add(root); }
    }
    this.inventoryRoots.set(targetId, [...roots]);
    this.rebuildInventoryWatchers();
  }

  /** Covers reported test directories, including custom filenames and cross-root testDir. */
  rebuildInventoryWatchers(): void {
    const roots = this.callbacks.subscribed() ? new Set([...this.inventoryRoots.values()].flat()) : new Set<string>();
    for (const [root, watcher] of this.inventoryWatchers) {
      if (!roots.has(root)) {
        watcher.dispose();
        this.inventoryWatchers.delete(root);
      }
    }
    for (const root of roots) {
      if (this.inventoryWatchers.has(root) || this.disposed) {
        continue;
      }
      // A recursive watcher can report only the new directory when a populated
      // tree is moved in or its files are created before child watches attach.
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
      watcher.onDidCreate(uri => this.inventoryChanged(root, uri, true));
      watcher.onDidChange(uri => this.inventoryChanged(root, uri, false));
      watcher.onDidDelete(uri => this.inventoryChanged(root, uri, false));
      this.inventoryWatchers.set(root, watcher);
    }
  }

  private async inventoryChanged(root: string, uri: vscode.Uri, created: boolean): Promise<void> {
    const source = /\.(?:[cm]?[jt]s|[jt]sx)$/.test(uri.fsPath);
    if (!source && !created) { return; }
    if (path.relative(root, uri.fsPath).split(path.sep).some(part =>
      ['node_modules', '.git', 'out', 'dist', 'test-results', 'playwright-report', 'blob-report'].includes(part))) {
      return;
    }
    if (!source) {
      const stat = await vscode.workspace.fs.stat(uri).then(value => value, () => undefined);
      if (!stat || !(stat.type & vscode.FileType.Directory) || !this.inventoryWatchers.has(root)) { return; }
    }
    const configChanged = isConfigFile(uri.fsPath) || this.callbacks.targets().some(target => target.configFile === uri.fsPath);
    const owners = [...this.inventoryRoots].filter(([, directories]) => directories.includes(root)).map(([id]) => id);
    if (owners.length) { this.callbacks.refresh(uri.fsPath, configChanged, source && created && !configChanged, owners); }
  }

  private rebuildTestWatchers(): void {
    for (const disposable of this.testWatcherDisposables.splice(0)) {
      disposable.dispose();
    }
    if (this.disposed) {
      return;
    }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      for (const pattern of new Settings(folder.uri).discoveryWatchPatterns) {
        const dependencyWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, pattern));
        const dependencyChanged = (uri: vscode.Uri) => this.callbacks.refresh(uri.fsPath, false, true);
        this.testWatcherDisposables.push(dependencyWatcher, dependencyWatcher.onDidCreate(dependencyChanged),
          dependencyWatcher.onDidChange(dependencyChanged), dependencyWatcher.onDidDelete(dependencyChanged));
      }
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, new Settings(folder.uri).codeLensPattern),
      );
      const refresh = (uri: vscode.Uri, created: boolean) => {
        const configChanged = isConfigFile(uri.fsPath)
          || this.callbacks.targets().some((target) => target.configFile === uri.fsPath);
        this.callbacks.refresh(uri.fsPath, configChanged, created && !configChanged);
      };
      this.testWatcherDisposables.push(
        watcher,
        watcher.onDidCreate((uri) => refresh(uri, true)),
        watcher.onDidChange((uri) => refresh(uri, false)),
        watcher.onDidDelete((uri) => refresh(uri, false)),
      );
    }
  }

  private rebuildTargetConfigWatchers(): void {
    for (const disposable of this.targetConfigWatcherDisposables.splice(0)) {
      disposable.dispose();
    }
    if (this.disposed) {
      return;
    }
    const watched = new Set<string>();
    for (const target of this.callbacks.targets()) {
      const coveredByConfigWatcher = target.configFile
        && isConfigFile(target.configFile)
        && (vscode.workspace.workspaceFolders ?? []).some((folder) => containsPath(folder.uri.fsPath, target.configFile ?? ''));
      if (
        !target.configFile
        || coveredByConfigWatcher
        || watched.has(target.configFile)
      ) {
        continue;
      }
      watched.add(target.configFile);
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.dirname(target.configFile), path.basename(target.configFile)),
      );
      const refresh = (uri: vscode.Uri) => this.callbacks.refresh(uri.fsPath, true);
      this.targetConfigWatcherDisposables.push(
        watcher,
        watcher.onDidCreate(refresh),
        watcher.onDidChange(refresh),
        watcher.onDidDelete(refresh),
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const watcher of this.inventoryWatchers.values()) {
      watcher.dispose();
    }
    this.inventoryWatchers.clear();
    this.inventoryRoots.clear();
    for (const disposable of this.testWatcherDisposables.splice(0)) {
      disposable.dispose();
    }
    for (const disposable of this.targetConfigWatcherDisposables.splice(0)) {
      disposable.dispose();
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
