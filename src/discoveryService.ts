import * as path from 'path';
import * as vscode from 'vscode';
import {
  containsPath,
  discoveryPickerCandidates,
  isBenignNoTestsFailure,
  rankDiscoveryTargets,
} from './core/discoveryPolicy';
import { buildDiscoveryArguments } from './core/runArguments';
import { parseDiscoveryOutput } from './core/discoveryParser';
import { DiscoveredConfig } from './core/model';
import { targetsForChangedPath } from './core/refreshRouting';
import { DiscoveryCache, DiscoveryDiagnostics, discoveryKey, modelContainsFile, patchInventory, scopeInventory } from './core/discoveryCache';
import { DiscoveryScheduler, runWithConcurrency, waitForCaller } from './discoveryScheduler';
import { isSupportedPlaywrightVersion } from './core/version';
import { discoverRunTargets, isInventoryTarget, isTestFile } from './configDiscovery';
import { DiscoveryWatchers } from './discoveryWatchers';
import { runDiscoveryCommand } from './discoveryCommand';
import { RunTarget } from './runTarget';
import { Settings } from './settings';

const TEST_DISCOVERY_TIMEOUT_MS = 60_000;
const CLI_PROBE_TIMEOUT_SECONDS = 15;

export type { DiscoveryDiagnostics } from './core/discoveryCache';

export interface TargetDiscovery {
  target: RunTarget;
  model?: DiscoveredConfig;
  error?: string;
  scopeFile?: string;
  /** The previous complete inventory is now stale, regardless of scope. */
  invalidated?: boolean;
}

/** One debounced refresh owns the inventory until it finishes or a newer change supersedes it. */
class SaveRefresh {
  finish!: () => void;
  readonly settled = new Promise<void>((resolve) => { this.finish = resolve; });

  constructor(readonly patch?: { file: string; base: DiscoveredConfig }) {}
}

/**
 * Owns Playwright CLI discovery: lazily runs `playwright test --list
 * --reporter=json` per config, caches the parsed tree, and refreshes when
 * test or config files are saved or changed externally.
 */
export class DiscoveryService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<TargetDiscovery>();
  private readonly targetsEmitter = new vscode.EventEmitter<readonly RunTarget[]>();
  private readonly output = vscode.window.createOutputChannel('Playwright CodeLens Runner');
  private readonly context: vscode.ExtensionContext;
  private targets: RunTarget[] = [];
  private targetRefresh: Promise<RunTarget[]> | undefined;
  private readonly cache = new DiscoveryCache();
  private readonly watchers: DiscoveryWatchers;
  private readonly scheduler = new DiscoveryScheduler();
  private readonly retiredTargetIds = new Set<string>();
  private readonly pendingRefreshes = new Map<string, { rescan: boolean; broad: boolean; targetIds: string[] }>();
  private readonly saveRefreshes = new Map<string, SaveRefresh>();
  private readonly refreshWaiters = new Set<() => void>();
  private activeFileRefreshes = 0;
  private refreshTimer: NodeJS.Timeout | undefined;
  private fullRefreshRunning = false;
  private fullRefreshPending = false;
  private targetRefreshSequence = 0;
  private inventorySubscribers = 0;
  private readonly pendingInventory = new Set<string>();
  private inventoryTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  readonly onDidDiscover = this.emitter.event;
  readonly onDidChangeTargets = this.targetsEmitter.event;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
    this.watchers = new DiscoveryWatchers({
      targets: () => this.targets,
      subscribed: () => this.inventorySubscribers > 0,
      refresh: (...args) => this.scheduleRefresh(...args),
      reset: () => {
        this.invalidateAllTargets(true);
        this.queueRefreshAll();
      },
      closed: () => {
        for (const target of this.targets) { this.trimFileCache(target.id); }
      },
    });
  }

  get currentTargets(): RunTarget[] {
    return this.targets;
  }

  /** Keeps complete inventories current while a workspace explorer consumes them. */
  subscribeInventory(): vscode.Disposable {
    this.inventorySubscribers++;
    for (const target of this.targets) {
      this.queueInventory(target.id);
    }
    let released = false;
    return new vscode.Disposable(() => {
      if (released) {
        return;
      }
      released = true;
      this.inventorySubscribers--;
      if (this.inventorySubscribers === 0) {
        this.pendingInventory.clear();
        clearTimeout(this.inventoryTimer);
        this.inventoryTimer = undefined;
        this.watchers.rebuildInventoryWatchers();
      }
    });
  }

  async refreshInventory(targetId?: string, force = true): Promise<void> {
    await this.refreshTargets();
    if (this.disposed) {
      return;
    }
    const targets = this.targets.filter((target) => isInventoryTarget(target) && (!targetId || target.id === targetId));
    await runWithConcurrency(targets, 4, (target) => this.discover(target, undefined, force));
  }

  private queueInventory(targetId: string): void {
    const target = this.targets.find((candidate) => candidate.id === targetId);
    if (this.disposed || this.inventorySubscribers === 0 || this.saveRefreshes.has(targetId) || !target || !isInventoryTarget(target)) {
      return;
    }
    this.pendingInventory.add(targetId);
    if (this.inventoryTimer) {
      return;
    }
    this.inventoryTimer = setTimeout(() => {
      this.inventoryTimer = undefined;
      const ids = [...this.pendingInventory];
      this.pendingInventory.clear();
      void Promise.all(ids.map(async (id) => {
        const current = this.targets.find((candidate) => candidate.id === id);
        if (!current || this.disposed || this.inventorySubscribers === 0 || !isInventoryTarget(current)) {
          return;
        }
        const revision = this.revisionFor(id);
        await this.discover(current);
        if (!this.disposed && this.revisionFor(id) === revision && this.targets.includes(current)) {
          this.emitter.fire({ target: current, model: this.cache.inventories.get(id), error: this.errorFor(id) });
        }
      })).catch((error: unknown) => {
        this.output.appendLine(`Inventory refresh failed: ${errorMessage(error)}`);
      });
    }, 300);
  }

  cachedModel(targetId: string): DiscoveredConfig | undefined {
    return this.cache.inventories.get(targetId);
  }

  cachedModelForFile(targetId: string, scopeFile: string): DiscoveredConfig | undefined {
    return this.cache.model(targetId, scopeFile);
  }

  knownProjects(targetId: string): string[] | undefined {
    return this.cache.projectMetadata.get(targetId);
  }

  versionFor(targetId: string): string | undefined {
    return this.cache.versions.get(targetId);
  }

  revisionFor(targetId: string): number {
    return this.scheduler.revisionFor(targetId);
  }

  /** A provisional editor owner; this never runs the workspace CLI. */
  async provisionalTargetForFile(file: string): Promise<RunTarget | undefined> {
    const targets = this.targets.length > 0 ? this.targets : await this.refreshTargets();
    const ordered = this.rankTargetsForPath(targets, file);
    const stored = this.context.workspaceState.get<string>(configOwnerKey(file));
    return ordered.find((target) => target.id === stored)
      ?? ordered.find((target) => modelContainsFile(this.cachedModelForFile(target.id, file) ?? this.cache.inventories.get(target.id), path.normalize(file)))
      ?? ordered[0];
  }

  diagnosticsFor(targetId: string, scopeFile?: string): DiscoveryDiagnostics | undefined {
    return this.cache.diagnosticsFor(targetId, scopeFile);
  }

  showDiagnostics(targetId: string, scopeFile?: string): void {
    const diagnostic = this.diagnosticsFor(targetId, scopeFile);
    if (!diagnostic) {
      const target = this.targets.find((candidate) => candidate.id === targetId);
      const displayId = target ? this.sanitize(target, targetId) : targetId;
      this.output.appendLine(`No discovery attempt has been recorded for ${displayId}.`);
      this.output.show(true);
      return;
    }
    this.output.appendLine('');
    this.output.appendLine(`Selected discovery details for ${diagnostic.targetId}:`);
    this.appendDiagnostic(diagnostic);
    this.output.show(true);
  }

  errorFor(targetId: string, scopeFile?: string): string | undefined {
    return this.cache.errorFor(targetId, scopeFile);
  }

  refreshTargets(): Promise<RunTarget[]> {
    if (this.targetRefresh) {
      return this.targetRefresh;
    }
    const refresh = this.doRefreshTargets().finally(() => {
      if (this.targetRefresh === refresh) {
        this.targetRefresh = undefined;
      }
    });
    this.targetRefresh = refresh;
    return refresh;
  }

  private async doRefreshTargets(): Promise<RunTarget[]> {
    if (this.disposed) {
      return [];
    }
    const sequence = ++this.targetRefreshSequence;
    const nextTargets = await discoverRunTargets();
    if (this.disposed || sequence !== this.targetRefreshSequence) {
      return this.targets;
    }

    const previous = new Map(this.targets.map((target) => [target.id, target]));
    const next = new Map(nextTargets.map((target) => [target.id, target]));
    for (const [id, target] of previous) {
      const replacement = next.get(id);
      if (!replacement || targetFingerprint(replacement) !== targetFingerprint(target)) {
        this.invalidateTarget(id, !replacement);
      }
    }
    this.targets = nextTargets;
    this.watchers.updateTargets();
    this.targetsEmitter.fire(this.targets);
    for (const target of this.targets) {
      this.retiredTargetIds.delete(target.id);
    }
    for (const target of this.targets) {
      this.emitter.fire({ target, model: this.cache.inventories.get(target.id), error: this.errorFor(target.id) });
      this.queueInventory(target.id);
    }
    return this.targets;
  }

  /** Runs CLI discovery for a target, unless a valid cache entry exists. */
  async discover(target: RunTarget, token?: vscode.CancellationToken, force = false): Promise<DiscoveredConfig | undefined> {
    return this.discoverScoped(target, undefined, token, force);
  }

  /** Discovers only one file so CodeLens can appear before a monorepo-wide scan completes. */
  async discoverForFile(
    target: RunTarget,
    filePath: string,
    token?: vscode.CancellationToken,
    force = false,
  ): Promise<DiscoveredConfig | undefined> {
    return this.discoverScoped(target, filePath, token, force);
  }

  async refreshAll(token?: vscode.CancellationToken): Promise<void> {
    if (this.disposed || token?.isCancellationRequested) {
      return;
    }
    await this.refreshTargets();
    if (this.disposed || token?.isCancellationRequested) {
      return;
    }
    await runWithConcurrency(this.targets, 4, (target) => this.discover(target, token, true));
  }

  /** Returns the nearest target by filesystem topology without executing Playwright. */
  async nearestTargetForPath(fsPath: string): Promise<RunTarget | undefined> {
    if (this.disposed) {
      return undefined;
    }
    const targets = this.targets.length > 0 ? this.targets : await this.refreshTargets();
    const nearest = this.rankTargetsForPath(targets, fsPath)[0];
    const cachedRootDir = nearest ? this.cachedRootDirFor(nearest, fsPath) : undefined;
    return nearest && (
      Boolean(cachedRootDir && containsPath(cachedRootDir, fsPath))
      ||
      containsPath(nearest.configDir, fsPath)
      || containsPath(nearest.workspaceFolder.uri.fsPath, fsPath)
    ) ? nearest : undefined;
  }

  /** Resolves an owning config and persists explicit choices when requested. */
  async resolveTargetForFile(
    fsPath: string,
    options: { prompt?: boolean; forcePrompt?: boolean; token?: vscode.CancellationToken } = {},
  ): Promise<RunTarget | undefined> {
    if (this.disposed || options.token?.isCancellationRequested) {
      return undefined;
    }
    const targets = this.targets.length > 0 ? this.targets : await this.refreshTargets();
    const orderedTargets = this.rankTargetsForPath(targets, fsPath);
    if (orderedTargets.length === 0) {
      return undefined;
    }
    const localTargets = orderedTargets.filter((target) => containsPath(target.workspaceFolder.uri.fsPath, fsPath));
    const fallbackTargets = localTargets.length > 0 ? localTargets : orderedTargets;

    const ownerKey = configOwnerKey(fsPath);
    const stored = this.context.workspaceState.get<string>(ownerKey);
    if (!options.forcePrompt && stored) {
      const persisted = orderedTargets.find((target) => target.id === stored);
      if (persisted) {
        const model = await this.discoverForFile(persisted, fsPath, options.token);
        if (options.token?.isCancellationRequested) {
          return undefined;
        }
        if (!model || modelContainsFile(model, path.normalize(fsPath))) {
          // Keep an explicit owner when its CLI failed: returning it surfaces
          // Details/Retry instead of silently switching execution settings.
          return persisted;
        }
      }
      await this.context.workspaceState.update(ownerKey, undefined);
    }

    const normalizedFile = path.normalize(fsPath);
    const cachedOwners = orderedTargets.filter((target) => {
      const scoped = this.cache.files.get(discoveryKey(target.id, fsPath));
      return scoped
        ? modelContainsFile(scoped, normalizedFile)
        : modelContainsFile(this.cache.inventories.get(target.id), normalizedFile);
    });
    const scanAll = options.forcePrompt || options.prompt === true;
    if (!scanAll && cachedOwners.length > 0) {
      return cachedOwners[0];
    }

    if (!scanAll) {
      let firstFailure: RunTarget | undefined;
      for (const target of orderedTargets) {
        const model = await this.discoverForFile(target, fsPath, options.token);
        if (options.token?.isCancellationRequested) {
          return undefined;
        }
        if (modelContainsFile(model, normalizedFile)) {
          return target;
        }
        if (!model && this.errorFor(target.id, fsPath)) {
          firstFailure ??= target;
        }
      }
      return firstFailure ?? fallbackTargets[0];
    }

    const discovered = await Promise.all(orderedTargets.map(async (target) => ({
      target,
      model: await this.discoverForFile(target, fsPath, options.token),
    })));
    if (options.token?.isCancellationRequested) {
      return undefined;
    }
    const owning = discovered.filter(({ model }) => modelContainsFile(model, normalizedFile)).map(({ target }) => target);
    const failed = discovered
      .filter(({ target, model }) => !model && Boolean(this.errorFor(target.id, fsPath)))
      .map(({ target }) => target);
    const candidates = discoveryPickerCandidates(owning, fallbackTargets, failed);
    if (candidates.length === 1 || options.prompt === false) {
      return candidates[0];
    }

    const picked = await vscode.window.showQuickPick(
      candidates.map((target) => ({
        label: targetLabelForResolver(target),
        description: targetDescriptionForResolver(target),
        detail: this.errorFor(target.id, fsPath) ? 'Discovery failed — select for Details/Retry' : undefined,
        target,
      })),
      {
        title: `Select the Playwright config that owns ${path.basename(fsPath)}`,
        placeHolder: 'This choice is remembered for the file',
      },
    );
    if (!picked) {
      return undefined;
    }
    await this.context.workspaceState.update(ownerKey, picked.target.id);
    if (this.disposed) {
      return undefined;
    }
    this.emitter.fire({
      target: picked.target,
      model: this.cache.files.get(discoveryKey(picked.target.id, fsPath)) ?? this.cache.inventories.get(picked.target.id),
      error: this.errorFor(picked.target.id, fsPath),
      scopeFile: fsPath,
    });
    return picked.target;
  }

  async selectTargetForFile(fsPath: string): Promise<RunTarget | undefined> {
    return this.resolveTargetForFile(fsPath, { forcePrompt: true });
  }

  private queueRefreshAll(): void {
    this.fullRefreshPending = true;
    if (this.fullRefreshRunning) {
      return;
    }
    this.fullRefreshRunning = true;
    void (async () => {
      try {
        while (this.fullRefreshPending && !this.disposed) {
          this.fullRefreshPending = false;
          if (this.inventorySubscribers > 0) {
            await this.refreshInventory();
          } else {
            await this.refreshAll();
          }
        }
      } catch (error) {
        this.output.appendLine(`Automatic discovery refresh failed: ${errorMessage(error)}`);
      } finally {
        this.fullRefreshRunning = false;
      }
    })();
  }

  /** Waits for save and watcher notifications to settle before verifying a run. */
  refreshSavedFiles(files: string[]): Promise<void> {
    if (this.disposed || files.length === 0) {
      return Promise.resolve();
    }
    const settled = new Promise<void>((resolve) => this.refreshWaiters.add(resolve));
    for (const file of files) {
      this.scheduleRefresh(file);
    }
    return settled;
  }

  private resolveRefreshWaiters(): void {
    if (!this.disposed && (this.refreshTimer || this.pendingRefreshes.size > 0 || this.activeFileRefreshes > 0)) {
      return;
    }
    for (const resolve of this.refreshWaiters) {
      resolve();
    }
    this.refreshWaiters.clear();
  }

  /** Only a single known spec can be patched. A helper, a second file or a broad event requires a full list. */
  private planSave(targetId: string, file: string, full: boolean): SaveRefresh {
    if (full || !isTestFile(file)) { return new SaveRefresh(); }
    const pending = this.saveRefreshes.get(targetId);
    if (pending) {
      return new SaveRefresh(pending.patch?.file === file ? pending.patch : undefined);
    }
    const base = this.cache.inventories.get(targetId);
    return new SaveRefresh(base && !base.errors.length && modelContainsFile(base, file) ? { file, base } : undefined);
  }

  private scheduleRefresh(fsPath: string, rescanTargets = false, broad = false, ownerIds: readonly string[] = []): void {
    if (this.disposed) {
      return;
    }
    fsPath = path.normalize(fsPath);
    const affected = this.changedTargets([{ path: fsPath, rescan: rescanTargets, broad, targetIds: [...ownerIds] }]);
    const pending = this.pendingRefreshes.get(fsPath);
    this.pendingRefreshes.set(fsPath, {
      rescan: (pending?.rescan ?? false) || rescanTargets,
      broad: (pending?.broad ?? false) || broad,
      targetIds: [...new Set([...(pending?.targetIds ?? []), ...affected.map((target) => target.id)])],
    });
    for (const target of affected) {
      const refresh = this.inventorySubscribers > 0 && isInventoryTarget(target)
        ? this.planSave(target.id, fsPath, rescanTargets || broad) : undefined;
      this.invalidateTarget(target.id, false, rescanTargets, refresh);
      this.emitter.fire({ target, scopeFile: rescanTargets || broad ? undefined : fsPath });
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      const changes = [...this.pendingRefreshes].map(([path, flags]) => ({ path, ...flags }));
      this.pendingRefreshes.clear();
      const refreshes = new Map<string, SaveRefresh>();
      for (const id of changes.flatMap((change) => change.targetIds)) {
        const refresh = this.saveRefreshes.get(id);
        if (refresh) { refreshes.set(id, refresh); }
      }
      this.activeFileRefreshes++;
      void this.refreshForFiles(changes, refreshes).catch((error: unknown) => {
        if (!this.disposed) {
          this.output.appendLine(`File-triggered discovery refresh failed: ${errorMessage(error)}`);
        }
      }).finally(() => {
        for (const [id, refresh] of refreshes) {
          if (this.saveRefreshes.get(id) === refresh) { this.saveRefreshes.delete(id); }
          refresh.finish();
        }
        this.activeFileRefreshes--;
        this.resolveRefreshWaiters();
      });
    }, 300);
  }

  private async refreshForFiles(changes: { path: string; rescan: boolean; broad?: boolean; targetIds?: string[] }[],
    refreshes = new Map<string, SaveRefresh>()): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (changes.some((change) => change.rescan)) {
      await this.refreshTargets();
    }
    if (this.disposed) {
      return;
    }
    let targets = this.changedTargets(changes);
    if (targets.length === 0 && !changes.some((change) => change.rescan)) {
      await this.refreshTargets();
      targets = this.changedTargets(changes);
    }
    if (changes.every((change) => change.targetIds === undefined)) {
      for (const target of targets) {
        this.invalidateTarget(target.id, false, changes.some((change) => change.rescan));
      }
    }
    await Promise.all(targets.map(async (target) => {
      const refresh = refreshes.get(target.id);
      if (refresh && this.saveRefreshes.get(target.id) === refresh) {
        await this.refreshSavedInventory(target, refresh);
        return;
      }
      if (this.inventorySubscribers > 0) {
        if (isInventoryTarget(target)) { await this.discover(target); }
        return;
      }
      if (changes.some((change) => change.broad || change.rescan && (change.targetIds?.includes(target.id) || change.path === target.configFile))) {
        await this.discover(target);
        return;
      }
      const files = new Set(changes.filter((change) => !change.rescan).map((change) => change.path));
      for (const editor of vscode.window.visibleTextEditors) {
        if (this.isTestDocument(editor.document) && containsPath(target.workspaceFolder.uri.fsPath, editor.document.uri.fsPath)) {
          files.add(editor.document.uri.fsPath);
        }
      }
      await Promise.all([...files].map((file) => this.discoverForFile(target, file)));
    }));
  }

  private async refreshSavedInventory(target: RunTarget, refresh: SaveRefresh): Promise<void> {
    if (refresh.patch) {
      const { file, base } = refresh.patch;
      const report = await this.discoverCurrent(target, file);
      if (this.saveRefreshes.get(target.id) !== refresh || !this.isCurrentTarget(target)) { return; }
      const model = report && patchInventory(base, file, report);
      if (model) {
        this.cache.store(target.id, undefined, model);
        this.watchers.updateInventory(target.id, model, false);
        this.emitter.fire({ target, model });
        return;
      }
      // Partial/error reports and changes to config metadata cannot safely update one file.
      this.cache.invalidate(target.id, false);
    }
    await this.discoverCurrent(target, undefined);
  }

  private changedTargets(changes: { path: string; rescan: boolean; broad?: boolean; targetIds?: string[] }[]): RunTarget[] {
    const selected = new Map<string, RunTarget>();
    for (const change of changes) {
      for (const id of change.targetIds ?? []) {
        const target = this.targets.find((candidate) => candidate.id === id);
        if (target) {
          selected.set(id, target);
        }
      }
      if (change.broad) {
        for (const target of this.targets) {
          selected.set(target.id, target);
        }
        continue;
      }
      const knownOwners = change.rescan ? [] : this.knownOwnersForFile(change.path);
      for (const target of targetsForChangedPath(this.targets, change.path, change.rescan, knownOwners)) {
        selected.set(target.id, target);
      }
    }
    return [...selected.values()];
  }

  private async discoverScoped(
    target: RunTarget,
    scopeFile: string | undefined,
    callerToken: vscode.CancellationToken | undefined,
    force: boolean,
  ): Promise<DiscoveredConfig | undefined> {
    if (this.disposed || callerToken?.isCancellationRequested || !this.isCurrentTarget(target)) {
      return undefined;
    }
    if (force) {
      const scope = scopeFile ? path.normalize(scopeFile) : '<full>';
      return this.scheduler.force(target.id, scope, callerToken, async () => {
        if (this.disposed || !this.isCurrentTarget(target)) {
          return undefined;
        }
        // Each force starts a new generation only after the preceding force
        // for this target has settled. This still supersedes ordinary stale
        // work without allowing overlapping refreshes to cancel each other.
        this.invalidateTarget(target.id);
        return this.discoverScoped(target, scopeFile, undefined, false);
      });
    }
    // CodeLens ownership checks during the debounce must share the save's CLI job.
    const refresh = this.saveRefreshes.get(target.id);
    if (refresh) {
      await waitForCaller(refresh.settled, callerToken);
      return this.discoverScoped(target, scopeFile, callerToken, false);
    }
    return this.discoverCurrent(target, scopeFile, callerToken);
  }

  private async discoverCurrent(target: RunTarget, scopeFile?: string,
    callerToken?: vscode.CancellationToken): Promise<DiscoveredConfig | undefined> {
    const cached = this.cache.model(target.id, scopeFile);
    if (cached) { return cached; }
    if (this.cache.hasFailure(target.id, scopeFile)) { return undefined; }
    const inventory = this.cache.inventories.get(target.id);
    if (scopeFile && this.inventorySubscribers > 0 && inventory && !inventory.errors.length) {
      const scoped = scopeInventory(inventory, scopeFile);
      this.cache.store(target.id, scopeFile, scoped);
      this.trimFileCache(target.id);
      return scoped;
    }
    return this.scheduler.schedule(target.id, scopeFile, callerToken,
      (revision, token) => this.doDiscover(target, scopeFile, revision, token));
  }

  private async doDiscover(
    target: RunTarget,
    scopeFile: string | undefined,
    revision: number,
    token: vscode.CancellationToken,
  ): Promise<DiscoveredConfig | undefined> {
    if (!this.canCommit(target, revision, token)) {
      return undefined;
    }
    const startedAt = Date.now();
    const args = buildDiscoveryArguments({
      configFile: target.configFile,
      cwd: target.cwd,
      files: scopeFile ? [scopeFile] : undefined,
    });
    let cliVersion = this.cache.versions.get(target.id);
    if (!this.cache.unsupported.has(target.id)) {
      const probe = cliVersion
        ? { output: cliVersion, ok: true, timedOut: false }
        : await this.scheduler.probeVersion(target, token);
      if (!this.canCommit(target, revision, token)) {
        return undefined;
      }
      if (!probe.ok) {
        const message = probe.timedOut
          ? this.sanitize(
            target,
            `Playwright CLI version check timed out after ${CLI_PROBE_TIMEOUT_SECONDS} seconds for ${target.configDir}. (tried: ${commandPreview(target, [])})`,
          )
          : this.sanitize(
            target,
            `Playwright CLI not found for ${target.configDir}. Install @playwright/test locally or set playwrightCodeLensRunner.cli.executable. (tried: ${commandPreview(target, [])})`,
          );
        this.cache.cliErrors.set(target.id, message);
        this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, [], message);
        this.emitter.fire({ target, error: message, scopeFile });
        return undefined;
      }
      cliVersion = probe.output;
      this.cache.versions.set(target.id, cliVersion);
      this.cache.cliErrors.delete(target.id);
      if (!isSupportedPlaywrightVersion(probe.output)) {
        const message = this.sanitize(target, `Playwright Test >= 1.38 is required (detected: ${probe.output}).`);
        this.cache.unsupported.set(target.id, message);
        this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, [], message);
        this.emitter.fire({ target, error: message, scopeFile });
        return undefined;
      }
    } else {
      const message = this.cache.unsupported.get(target.id);
      this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, [], message);
      this.emitter.fire({ target, error: message, scopeFile });
      return undefined;
    }

    let command;
    try {
      command = await runDiscoveryCommand(target.cli, args, {
        cwd: target.cwd, env: target.env, cancellation: token, timeoutMs: TEST_DISCOVERY_TIMEOUT_MS,
      });
    } catch (error) {
      if (!this.canCommit(target, revision, token)) { return undefined; }
      const message = this.sanitize(target, `Playwright discovery failed: ${errorMessage(error)}`);
      this.cache.recordError(target.id, scopeFile, message);
      this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, [], message);
      this.emitter.fire({ target, error: message, scopeFile });
      return undefined;
    }
    const { result, stderr, report, source } = command;
    if (result.cancelled || !this.canCommit(target, revision, token)) {
      return undefined;
    }
    if (result.timedOut) {
      const message = this.sanitize(
        target,
        `Playwright test discovery timed out after ${TEST_DISCOVERY_TIMEOUT_MS / 1000} seconds for ${scopeFile ?? target.configDir}.`,
      );
      this.cache.recordError(target.id, scopeFile, message);
      this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, [], message);
      this.emitter.fire({ target, error: message, scopeFile });
      return undefined;
    }
    const model = parseDiscoveryOutput(report, {
      id: target.id,
      cwd: target.cwd,
      configFile: target.configFile,
    }, source);
    const noTests = result.exitCode !== 0
      && model.files.length === 0
      && isBenignNoTestsFailure(stderr, model.errors);
    if (!scopeFile) {
      this.watchers.updateInventory(target.id, model, !noTests && (result.exitCode !== 0 || model.errors.length > 0));
    }
    if (noTests) {
      // Empty configs and file ownership misses are successful inventories.
      model.errors = [];
      this.cache.store(target.id, scopeFile, model);
      this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, model.projects, undefined);
      this.emitter.fire({ target, model, scopeFile });
      return model;
    }
    if (result.exitCode !== 0 && model.files.length === 0) {
      const message = this.sanitize(target, model.errors.join('\n') || stderr.trim() || `Playwright discovery failed (exit code ${result.exitCode}).`);
      this.cache.recordError(target.id, scopeFile, message);
      this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, model.projects, message);
      // Diagnostics still need the reporter's error locations when no tests load.
      model.errors = model.errors.map((error) => this.sanitize(target, error));
      this.emitter.fire({ target, model, error: message, scopeFile });
      return undefined;
    }
    const modelErrors = model.errors.map((error) => this.sanitize(target, error));
    model.errors = modelErrors;
    const modelError = modelErrors.join('\n') || undefined;
    this.cache.store(target.id, scopeFile, model, modelError);
    this.recordDiagnostics(target, startedAt, cliVersion, args, scopeFile, model.projects, modelError);
    this.emitter.fire({ target, model, error: modelError, scopeFile });
    return model;
  }

  private rankTargetsForPath(targets: readonly RunTarget[], fsPath: string): RunTarget[] {
    return rankDiscoveryTargets(targets, fsPath, (target) => ({
      id: target.id,
      configDir: target.configDir,
      workspaceDir: target.workspaceFolder.uri.fsPath,
      cachedRootDir: this.cachedRootDirFor(target, fsPath),
    }));
  }

  private cachedRootDirFor(target: RunTarget, fsPath: string): string | undefined {
    return this.cache.files.get(discoveryKey(target.id, fsPath))?.rootDir
      ?? this.cache.inventories.get(target.id)?.rootDir;
  }

  private knownOwnersForFile(fsPath: string): RunTarget[] {
    const normalized = path.normalize(fsPath);
    const selected = new Map<string, RunTarget>();
    const stored = this.context.workspaceState.get<string>(configOwnerKey(fsPath));
    for (const target of this.targets) {
      if (target.id === stored) {
        selected.set(target.id, target);
      }
      const scoped = this.cache.files.get(discoveryKey(target.id, normalized));
      // A second save can arrive while the old inventory is hidden from consumers.
      const complete = this.cache.inventories.get(target.id) ?? this.saveRefreshes.get(target.id)?.patch?.base;
      if (scoped ? modelContainsFile(scoped, normalized) : modelContainsFile(complete, normalized)) {
        selected.set(target.id, target);
      }
    }
    return [...selected.values()];
  }

  private isCurrentTarget(target: RunTarget): boolean {
    const current = this.targets.find((candidate) => candidate.id === target.id);
    if (current) {
      return targetFingerprint(current) === targetFingerprint(target);
    }
    // Discovery is part of the exported API, so callers may supply an ad-hoc
    // target (for example, to diagnose an explicit CLI). Removed/stale target
    // IDs remain rejected until target discovery sees them again.
    return !this.retiredTargetIds.has(target.id);
  }

  private canCommit(target: RunTarget, revision: number, token: vscode.CancellationToken): boolean {
    return !this.disposed
      && !token.isCancellationRequested
      && this.revisionFor(target.id) === revision
      && this.isCurrentTarget(target);
  }

  private invalidateTarget(targetId: string, retire = false, clearCli = true, refresh?: SaveRefresh): void {
    if (retire) {
      this.retiredTargetIds.add(targetId);
    }
    this.saveRefreshes.get(targetId)?.finish();
    if (refresh) { this.saveRefreshes.set(targetId, refresh); }
    else { this.saveRefreshes.delete(targetId); }
    this.scheduler.invalidate(targetId);
    if (refresh?.patch) { this.cache.invalidateFile(targetId, refresh.patch.file); }
    else { this.cache.invalidate(targetId, clearCli); }
    const target = this.targets.find((candidate) => candidate.id === targetId);
    if (target) {
      this.emitter.fire({ target, invalidated: true });
    }
    if (retire || refresh) {
      this.pendingInventory.delete(targetId);
    } else {
      this.queueInventory(targetId);
    }
  }

  private invalidateAllTargets(clearTargets: boolean): void {
    if (clearTargets) {
      this.targetRefreshSequence++;
      this.targetRefresh = undefined;
    }
    const ids = new Set<string>([
      ...this.targets.map((target) => target.id),
      ...this.cache.targetIds(),
      ...this.scheduler.activeTargets,
    ]);
    for (const id of ids) {
      this.invalidateTarget(id, clearTargets);
    }
    if (clearTargets) {
      this.targets = [];
      this.watchers.updateTargets();
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    clearTimeout(this.inventoryTimer);
    this.inventoryTimer = undefined;
    this.pendingInventory.clear();
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.pendingRefreshes.clear();
    this.resolveRefreshWaiters();
    this.invalidateAllTargets(true);
    this.scheduler.dispose();
    this.watchers.dispose();
    this.output.dispose();
    this.emitter.dispose();
    this.targetsEmitter.dispose();
  }

  private recordDiagnostics(
    target: RunTarget,
    startedAt: number,
    cliVersion: string | undefined,
    args: string[],
    scopeFile: string | undefined,
    projects: string[],
    error: string | undefined,
  ): void {
    const sanitize = (value: string | undefined) => value === undefined ? undefined : this.sanitize(target, value);
    const diagnostic: DiscoveryDiagnostics = {
      targetId: this.sanitize(target, target.id),
      startedAt,
      durationMs: Date.now() - startedAt,
      cwd: this.sanitize(target, target.cwd),
      configFile: sanitize(target.configFile),
      cliVersion: sanitize(cliVersion),
      projects: projects.map((project) => this.sanitize(target, project)),
      commandPreview: commandPreview(target, args),
      scopeFile: sanitize(scopeFile),
      error: sanitize(error),
    };
    this.cache.record(target.id, scopeFile, diagnostic);
    this.appendDiagnostic(diagnostic);
    if (scopeFile) { this.trimFileCache(target.id); }
  }

  private isTestDocument(document: vscode.TextDocument): boolean {
    return document.uri.scheme === 'file' && vscode.languages.match(
      { scheme: 'file', pattern: new Settings(document.uri).codeLensPattern }, document,
    ) > 0;
  }

  private trimFileCache(targetId: string): void {
    this.cache.trim(targetId, new Set(vscode.workspace.textDocuments.map((document) => path.normalize(document.uri.fsPath))));
  }

  private appendDiagnostic(diagnostic: DiscoveryDiagnostics): void {
    this.output.appendLine(`[${new Date(diagnostic.startedAt).toISOString()}] Discovery${diagnostic.scopeFile ? ` for ${diagnostic.scopeFile}` : ''}`);
    this.output.appendLine(`  Config: ${diagnostic.configFile ?? '(none)'}`);
    this.output.appendLine(`  CWD: ${diagnostic.cwd}`);
    this.output.appendLine(`  CLI version: ${diagnostic.cliVersion ?? '(unavailable)'}`);
    this.output.appendLine(`  Projects: ${diagnostic.projects.length > 0 ? diagnostic.projects.join(', ') : '(none reported)'}`);
    this.output.appendLine(`  Duration: ${diagnostic.durationMs} ms`);
    this.output.appendLine(`  Command: ${diagnostic.commandPreview}`);
    if (diagnostic.error) {
      this.output.appendLine(`  Error: ${diagnostic.error}`);
    }
  }

  private sanitize(target: RunTarget, text: string): string {
    let sanitized = redactSensitiveText(text);
    for (const value of Object.values(target.env)) {
      if (value.length > 0) {
        sanitized = sanitized.split(value).join('<redacted>');
      }
    }
    return sanitized;
  }
}

function configOwnerKey(fsPath: string): string {
  return `playwrightCodeLensRunner.configOwner:${path.normalize(fsPath)}`;
}

function targetFingerprint(target: RunTarget): string {
  return JSON.stringify({
    id: target.id,
    workspaceFolder: target.workspaceFolder.uri.toString(),
    configFile: target.configFile,
    configDir: target.configDir,
    cwd: target.cwd,
    cli: target.cli,
    env: Object.entries(target.env).sort(([a], [b]) => a.localeCompare(b)),
    runOptions: target.runOptions,
  });
}

function targetLabelForResolver(target: RunTarget): string {
  return target.configFile
    ? path.basename(target.configFile)
    : `${path.basename(target.configDir)} (no config)`;
}

function targetDescriptionForResolver(target: RunTarget): string {
  const base = target.configFile ?? target.configDir;
  const relative = path.relative(target.workspaceFolder.uri.fsPath, base);
  return `${target.workspaceFolder.name}: ${relative || '.'}`;
}

function commandPreview(target: RunTarget, args: string[]): string {
  return sanitizeCommandArguments(target, [target.cli.executable, ...target.cli.argsPrefix, ...args])
    .map(shellQuote)
    .join(' ');
}

const SENSITIVE_OPTION = /^(--?|\/)(password|passwd|token|secret|api[_-]?key|authorization|cookie)(?:=(.*))?$/i;

function sanitizeCommandArguments(target: RunTarget, args: readonly string[]): string[] {
  const result: string[] = [];
  let redactNext = false;
  for (const argument of args) {
    if (redactNext) {
      result.push('<redacted>');
      redactNext = false;
      continue;
    }
    const sensitive = SENSITIVE_OPTION.exec(argument);
    if (sensitive) {
      if (sensitive[3] !== undefined) {
        result.push(`${sensitive[1]}${sensitive[2]}=<redacted>`);
      } else {
        result.push(argument);
        redactNext = true;
      }
      continue;
    }
    let sanitized = argument;
    for (const value of Object.values(target.env)) {
      if (value.length > 0) {
        sanitized = sanitized.split(value).join('<redacted>');
      }
    }
    result.push(sanitized);
  }
  return result;
}

function redactSensitiveText(text: string): string {
  return text.replace(
    /((?:--?|\/)(?:password|passwd|token|secret|api[_-]?key|authorization|cookie)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi,
    '$1<redacted>',
  );
}

function shellQuote(argument: string): string {
  return /^[a-zA-Z0-9_./:=+@%-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
