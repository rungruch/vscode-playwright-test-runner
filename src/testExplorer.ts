import * as vscode from 'vscode';
import { stripVTControlCharacters } from 'node:util';
import { CompanionCliRunner } from './companionRunner';
import { isInventoryTarget } from './configDiscovery';
import { EditorTestSelection } from './core/editorSelections';
import { explorerTree, ExplorerNode, ExplorerTestNode } from './core/explorerTree';
import { ExplorerResult, ExplorerResultProjector, resultDescription } from './core/explorerResults';
import { ExplorerFilter } from './core/explorerFilter';
import { DiscoveryService, TargetDiscovery } from './discoveryService';
import { RunTarget, targetLabel } from './runTarget';
import { SETTINGS_NAMESPACE, Settings } from './settings';
import { PlaywrightSidebar, RunElement } from './sidebar';

export type ExplorerElement = ExplorerNode
  | { kind: 'runHistory'; id: string; label: string }
  | { kind: 'runItem'; id: string; label: string; runElement: RunElement }
  | { kind: 'workspace'; id: string; label: string; folder: vscode.WorkspaceFolder; targetId?: string }
  | { kind: 'config'; id: string; label: string; targetId: string }
  | { kind: 'message'; id: string; label: string; error?: string; loading?: boolean }
  | { kind: 'retry' | 'details'; id: string; label: string; targetId: string };

interface InventoryState {
  target: RunTarget;
  nodes: ExplorerNode[];
  model?: TargetDiscovery['model'];
  refreshing: boolean;
  error?: string;
  revision: number;
}

const CONFIG_STATE_KEY = 'explorer.config';
const ALL_CONFIGS = 'all';

export interface ExplorerBrowseState {
  selectedTargetId?: string;
  configs: Array<{ id: string; label: string; folder: string; error?: string; refreshing: boolean }>;
  query: string;
  matching: number;
  total: number;
}

/** A complete workspace inventory, independent of editor-scoped CodeLens reports. */
export class PlaywrightTestExplorer implements vscode.TreeDataProvider<ExplorerElement>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ExplorerElement | undefined>();
  private readonly states = new Map<string, InventoryState>();
  private readonly disposables: vscode.Disposable[];
  private initializing = true;
  private startupError: string | undefined;
  private disposed = false;
  private readonly resultProjector = new ExplorerResultProjector();
  private resultNodes: ExplorerNode[] = [];
  private lastHasActiveRun: boolean | undefined;
  private results = new Map<string, ExplorerResult>();
  private readonly view: vscode.TreeView<ExplorerElement>;
  private configChoice: string | undefined;
  private query = '';
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private browseSelectionId: string | undefined;
  private readonly normalExpansion = new Map<string, boolean>();
  private readonly filter = new ExplorerFilter();
  private readonly browseEmitter = new vscode.EventEmitter<ExplorerBrowseState>();
  readonly onDidChangeTreeData = this.emitter.event;
  readonly onDidChangeBrowseState = this.browseEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly discovery: DiscoveryService,
    private readonly runner: CompanionCliRunner,
    private readonly sidebar: PlaywrightSidebar,
  ) {
    this.configChoice = context.workspaceState.get<string>(CONFIG_STATE_KEY);
    this.view = vscode.window.createTreeView('playwrightCodeLensRunner.testsView', { treeDataProvider: this, showCollapseAll: true });
    this.disposables = [
      this.emitter,
      this.browseEmitter,
      discovery.onDidChangeTargets((targets) => this.updateTargets(targets)),
      discovery.onDidDiscover((event) => this.updateDiscovery(event)),
      discovery.subscribeInventory(),
      this.view,
      this.view.onDidExpandElement(({ element }) => {
        if (!this.query.trim()) { this.normalExpansion.set(element.id, true); }
      }),
      this.view.onDidCollapseElement(({ element }) => {
        if (!this.query.trim()) { this.normalExpansion.set(element.id, false); }
      }),
      sidebar.onDidChangeRuns(() => this.refreshResults()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${SETTINGS_NAMESPACE}.sidebar.runsEnabled`)) {
          this.refreshResults();
        }
      }),
    ];
    this.updateTargets(discovery.currentTargets);
  }

  async initialize(): Promise<void> {
    await this.refresh(undefined, false);
  }

  async pickConfig(): Promise<void> {
    const states = this.sortedStates();
    if (states.length === 0) { return; }
    const picked = await vscode.window.showQuickPick([
      { label: 'All configs', description: this.configChoice === ALL_CONFIGS ? 'Selected' : undefined,
        targetId: undefined as string | undefined },
      ...states.map((state) => ({
        label: targetLabel(state.target),
        description: [state.target.workspaceFolder.name, this.configChoice === state.target.id ? 'Selected' : undefined,
          state.error ? 'Discovery failed' : state.refreshing ? 'Discovering…' : undefined].filter(Boolean).join(' · '),
        targetId: state.target.id,
      })),
    ], { title: 'Test Explorer Config', placeHolder: 'Choose a config to browse its tests', matchOnDescription: true });
    if (picked) { await this.selectConfig(picked.targetId); }
  }

  /** Changes only the browsed inventory; test selections retain their config identity. */
  async selectConfig(targetId: string | undefined): Promise<void> {
    if (targetId && !this.states.has(targetId)) { return; }
    this.configChoice = targetId ?? ALL_CONFIGS;
    this.refreshBrowse();
    await this.context.workspaceState.update(CONFIG_STATE_KEY, this.configChoice);
  }

  get browseState(): ExplorerBrowseState {
    const selected = this.states.get(this.configChoice ?? '');
    const projections = (selected ? [selected] : [...this.states.values()]).map((state) =>
      this.filter.project(state.nodes, this.query, state.target.workspaceFolder.uri.fsPath));
    return {
      selectedTargetId: selected?.target.id,
      configs: this.sortedStates().map((state) => ({ id: state.target.id, label: targetLabel(state.target),
        folder: state.target.workspaceFolder.name, error: state.error, refreshing: state.refreshing })),
      query: this.query,
      matching: projections.reduce((sum, projection) => sum + projection.matching, 0),
      total: projections.reduce((sum, projection) => sum + projection.total, 0),
    };
  }

  /** Window-session search, debounced without touching discovery. */
  setSearch(query: string): void {
    if (this.searchTimer) { clearTimeout(this.searchTimer); }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = undefined;
      if (this.disposed || query === this.query) { return; }
      this.browseSelectionId = this.view.selection[0]?.id ?? this.browseSelectionId;
      this.query = query;
      this.refreshBrowse();
      if (this.browseSelectionId) {
        const find = (nodes: ExplorerElement[], hidden = false): ExplorerElement | undefined => {
          for (const node of nodes) {
            if (node.id === this.browseSelectionId) { return hidden ? undefined : node; }
            const collapsed = !this.query.trim() && !(this.normalExpansion.get(node.id)
              ?? (node.kind === 'workspace' || node.kind === 'config'));
            const retained = find(this.getChildren(node), hidden || collapsed);
            if (retained) { return retained; }
          }
          return undefined;
        };
        const retained = find(this.getChildren());
        if (retained) { void this.view.reveal(retained, { select: true, focus: false }).then(undefined, () => undefined); }
      }
    }, 150);
  }

  async showResultOutput(element?: ExplorerElement): Promise<void> {
    const runId = element && this.results.get(element.id)?.runId;
    if (runId) { await this.runner.showOutput(runId); }
  }

  async showHistory(): Promise<void> {
    await vscode.commands.executeCommand('playwrightCodeLensRunner.testsView.focus');
    const history = this.getChildren().find((element) => element.kind === 'runHistory');
    if (history) { await this.view.reveal(history, { expand: true, select: false, focus: false }); }
  }

  getParent(element: ExplorerElement): ExplorerElement | undefined {
    const find = (parent?: ExplorerElement): ExplorerElement | undefined => {
      const children = this.getChildren(parent);
      if (children.some((child) => child.id === element.id)) { return parent; }
      for (const child of children) {
        const found = find(child);
        if (found) { return found; }
      }
      return undefined;
    };
    return find();
  }

  async refresh(targetId?: string, force = true): Promise<void> {
    this.startupError = undefined;
    try {
      await this.discovery.refreshInventory(targetId, force);
    } catch (error) {
      this.startupError = error instanceof Error ? error.message : String(error);
      for (const [id, state] of this.states) {
        if (!targetId || targetId === id) {
          state.error = this.startupError;
          state.refreshing = false;
        }
      }
    } finally {
      this.initializing = false;
      if (!this.disposed) {
        this.emitter.fire(undefined);
        this.browseEmitter.fire(this.browseState);
      }
    }
  }

  getChildren(element?: ExplorerElement): ExplorerElement[] {
    if (element?.kind === 'runHistory' || element?.kind === 'runItem') {
      return this.sidebar.runChildren(element.kind === 'runItem' ? element.runElement : undefined).map((runElement, index) => {
        const item = this.sidebar.runTreeItem(runElement);
        return { kind: 'runItem', id: item.id ?? `${element.id}:${index}`, label: typeof item.label === 'string' ? item.label : item.label?.label ?? '', runElement };
      });
    }
    if (!element) {
      const history: ExplorerElement[] = new Settings().sidebarRunsEnabled
        ? [{ kind: 'runHistory', id: 'run-history', label: 'Run History & Sessions' }] : [];
      const folders = new Map<string, vscode.WorkspaceFolder>();
      const selected = this.states.get(this.configChoice ?? '');
      for (const { target } of selected ? [selected] : this.shownStates()) {
        folders.set(target.workspaceFolder.uri.toString(), target.workspaceFolder);
      }
      if (folders.size > 0) {
        return [...[...folders].map(([uri, folder]): ExplorerElement => ({
            kind: 'workspace', id: `workspace:${uri}`, label: folder.name, folder,
            ...(selected ? { targetId: selected.target.id } : {}),
          })), ...history];
      }
      return [{ kind: 'message', id: 'empty', loading: this.initializing,
        label: this.initializing ? 'Discovering Playwright tests…' : this.query.trim() && this.states.size && !this.startupError
          ? 'No matching tests.' : this.startupError
          ? 'Playwright discovery failed. Use Refresh to retry.' : 'No Playwright projects found.',
        error: this.startupError }, ...history];
    }
    if (element.kind === 'workspace') {
      if (element.targetId) {
        return this.configChildren(element.targetId);
      }
      return this.shownStates()
        .filter(({ target }) => target.workspaceFolder.uri.toString() === element.folder.uri.toString())
        .map(({ target }) => ({ kind: 'config', id: `config:${target.id}`, label: targetLabel(target), targetId: target.id }));
    }
    if (element.kind === 'config') {
      return this.configChildren(element.targetId);
    }
    return element.kind === 'folder' || isTestNode(element) ? element.children : [];
  }

  private configChildren(targetId: string): ExplorerElement[] {
    const state = this.states.get(targetId);
    if (!state) {
      return [];
    }
    const id = `config:${targetId}`;
    const entries: ExplorerElement[] = [...this.filter.project(state.nodes, this.query, state.target.workspaceFolder.uri.fsPath).nodes];
    if (state.refreshing) {
      entries.unshift({ kind: 'message', id: `${id}:loading`, label: 'Discovering tests…', loading: true });
    } else if (state.error) {
      entries.unshift(
        { kind: 'message', id: `${id}:error`, label: 'Discovery failed', error: state.error },
        { kind: 'retry', id: `${id}:retry`, label: 'Retry Discovery', targetId },
        { kind: 'details', id: `${id}:details`, label: 'Discovery Details', targetId },
      );
    } else if (entries.length === 0) {
      entries.push({ kind: 'message', id: `${id}:empty`, label: this.query.trim() ? 'No matching tests.' : 'No Playwright tests found.' });
    }
    return entries;
  }

  getTreeItem(element: ExplorerElement): vscode.TreeItem {
    if (element.kind === 'runItem') {
      const item = this.sidebar.runTreeItem(element.runElement);
      item.id = element.id;
      return item;
    }
    if (element.kind === 'runHistory') {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = element.id;
      item.iconPath = new vscode.ThemeIcon('history');
      item.description = `${this.runner.runs.length} runs`;
      return item;
    }
    const root = element.kind === 'workspace' || element.kind === 'config';
    const branch = root || ((element.kind === 'folder' || isTestNode(element)) && element.children.length > 0);
    const expanded = Boolean(this.query.trim()) || (this.normalExpansion.get(element.id) ?? root);
    const item = new vscode.TreeItem(element.label, branch ? expanded ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    // Separate presentation expansion while retaining logical node/selection/result IDs.
    const browseNode = element.kind === 'workspace' || element.kind === 'config' || element.kind === 'folder' || isTestNode(element);
    item.id = this.query.trim() && browseNode ? `search:${JSON.stringify([this.query, element.id])}` : element.id;
    if (element.kind === 'workspace') {
      item.iconPath = new vscode.ThemeIcon('root-folder');
      item.resourceUri = element.folder.uri;
      item.accessibilityInformation = { label: element.label };
      if (element.targetId) {
        const state = this.states.get(element.targetId);
        item.contextValue = 'playwrightExplorer.config';
        item.description = state?.refreshing ? 'Refreshing…' : state?.error ? 'Discovery failed' : undefined;
        item.tooltip = state?.error ?? state?.target.configFile ?? state?.target.cwd;
      }
    } else if (element.kind === 'config') {
      const state = this.states.get(element.targetId);
      item.contextValue = 'playwrightExplorer.config';
      item.iconPath = new vscode.ThemeIcon(state?.refreshing ? 'sync~spin' : state?.error ? 'error' : 'settings-gear');
      item.description = state?.refreshing ? 'Refreshing…' : state?.error ? 'Discovery failed' : undefined;
      item.tooltip = state?.error ?? state?.target.configFile ?? state?.target.cwd;
      item.accessibilityInformation = { label: element.label };
    } else if (element.kind === 'folder') {
      item.iconPath = new vscode.ThemeIcon('folder');
      item.resourceUri = vscode.Uri.file(element.directory);
      item.contextValue = 'playwrightExplorer.folder';
      item.tooltip = element.directory;
    } else if (element.kind === 'message') {
      item.iconPath = new vscode.ThemeIcon(element.loading ? 'sync~spin' : element.error ? 'error' : 'info');
      item.tooltip = element.error ?? element.label;
    } else if (element.kind === 'retry' || element.kind === 'details') {
      item.iconPath = new vscode.ThemeIcon(element.kind === 'retry' ? 'refresh' : 'output');
      item.command = { title: element.label,
        command: element.kind === 'retry' ? 'playwrightCodeLensRunner.retryExplorerDiscovery' : 'playwrightCodeLensRunner.explorerDiscoveryDetails',
        arguments: [element] };
    } else if (isTestNode(element)) {
      item.iconPath = new vscode.ThemeIcon(element.kind === 'file' ? 'file-code' : element.kind === 'suite'
        ? 'symbol-class' : element.skipped ? 'circle-slash' : 'beaker');
      const state = this.states.get(element.targetId);
      const executable = Boolean(this.selectionFor(element));
      item.contextValue = executable ? `playwrightExplorer.executable${element.sharedDeclaration ? '.generated' : ''}`
        : 'playwrightExplorer.unavailable';
      if (state?.refreshing || state?.error) {
        item.description = 'Outdated';
      } else if (element.skipped) {
        item.description = 'Skipped';
      }
      const tooltip = [element.label];
      if (element.selection) {
        item.resourceUri = vscode.Uri.file(element.selection.file);
        tooltip.push(`${element.selection.file}:${element.selection.position.line + 1}`);
        item.command = { command: 'playwrightCodeLensRunner.openExplorerItem', title: 'Open Test Source', arguments: [element] };
      }
      if (element.projects.length) {
        tooltip.push(`Projects: ${element.projects.join(', ')}`);
      }
      if (element.tags.length) {
        tooltip.push(`Tags: ${element.tags.join(', ')}`);
      }
      if (element.skipped) {
        tooltip.push('Skipped by Playwright configuration or test declaration.');
      }
      if (element.sharedDeclaration) {
        tooltip.push('Run selects this exact case from the companion CLI.');
      }
      if (this.query.trim() && (element.kind === 'file' || element.kind === 'suite')) {
        tooltip.push('Run includes all tests in this scope, including tests hidden by search.');
      }
      item.tooltip = tooltip.join('\n');
    }
    const result = this.results.get(element.id);
    if (result && !(isTestNode(element) && item.description === 'Outdated')) {
      item.iconPath = resultIcon(result.status);
      item.description = resultDescription(result);
      const tooltip = new vscode.MarkdownString();
      tooltip.appendText(typeof item.tooltip === 'string' ? item.tooltip : element.label);
      tooltip.appendText(`\n\n${resultDescription(result)}`);
      if (result.message) { tooltip.appendCodeblock(stripVTControlCharacters(result.message)); }
      item.tooltip = tooltip;
      if (result.runId && item.contextValue?.startsWith('playwrightExplorer.executable')) {
        item.contextValue += '.result';
      }
    }
    return item;
  }

  /** Rejects stale menu payloads rather than running another test at their location. */
  selectionFor(element: ExplorerElement): EditorTestSelection | undefined {
    if (!isTestNode(element) || !element.selection) {
      return undefined;
    }
    const state = this.states.get(element.targetId);
    return state && !state.refreshing && !state.error
      && element.selection.discoveryRevision === state.revision
      && state.revision === this.discovery.revisionFor(element.targetId)
      ? element.selection : undefined;
  }

  private updateTargets(targets: readonly RunTarget[]): void {
    const eligible = targets.filter(isInventoryTarget);
    const ids = new Set(eligible.map((target) => target.id));
    for (const id of this.states.keys()) {
      if (!ids.has(id)) {
        this.states.delete(id);
      }
    }
    for (const target of eligible) {
      const state = this.states.get(target.id);
      if (state) {
        state.target = target;
      } else {
        this.states.set(target.id, { target, nodes: [], refreshing: true, revision: this.discovery.revisionFor(target.id) });
      }
    }
    if (this.states.size > 0 && this.configChoice !== ALL_CONFIGS && !this.states.has(this.configChoice ?? '')) {
      this.configChoice = this.sortedStates()[0].target.id;
      void this.context.workspaceState.update(CONFIG_STATE_KEY, this.configChoice);
    }
    this.refreshBrowse();
  }

  private sortedStates(): InventoryState[] {
    return [...this.states.values()].sort((a, b) => a.target.workspaceFolder.index - b.target.workspaceFolder.index
      || targetLabel(a.target).localeCompare(targetLabel(b.target)));
  }

  private shownStates(): InventoryState[] {
    return this.sortedStates().filter((state) => !this.query.trim() || state.error || state.refreshing
      || this.filter.project(state.nodes, this.query, state.target.workspaceFolder.uri.fsPath).matching > 0);
  }

  private updateDiscovery(event: TargetDiscovery): void {
    const state = this.states.get(event.target.id);
    if (!state) {
      return;
    }
    if (event.scopeFile && !event.invalidated) { return; }
    if (event.invalidated) {
      state.refreshing = true;
      state.error = undefined;
    } else if (!event.scopeFile && (event.model || event.error)) {
      const revision = this.discovery.revisionFor(event.target.id);
      // A queued inventory replay can deliver the same cache entry again.
      if (!state.refreshing && state.revision === revision && state.model === event.model && state.error === event.error) { return; }
      state.revision = revision;
      if (event.model && (!event.error || state.nodes.length === 0)) {
        state.model = event.model;
        state.nodes = explorerTree(event.model, state.revision, (file) => vscode.Uri.file(file).toString(), state.target.workspaceFolder.uri.fsPath);
      }
      state.error = event.error;
      state.refreshing = false;
    }
    this.refreshBrowse();
  }

  private refreshBrowse(): void {
    if (this.disposed) { return; }
    const selected = this.states.get(this.configChoice ?? '');
    // Keep complete suite totals under search, but skip configs outside the tree.
    this.resultNodes = selected?.nodes ?? this.shownStates().flatMap(state => state.nodes);
    this.refreshResults();
    this.browseEmitter.fire(this.browseState);
  }

  private refreshResults(): void {
    if (this.disposed) { return; }
    const enabled = new Settings().sidebarRunsEnabled;
    this.results = this.resultProjector.project(this.resultNodes, enabled ? this.runner.runs : []);
    const latest = enabled ? this.runner.latestRun : undefined;
    const active = enabled ? this.runner.runs.filter((run) => run.status === 'running') : [];
    const message = active.length ? `${active.length} run${active.length > 1 ? 's' : ''} in progress · ${active.reduce((sum, run) => sum + (run.completedTests ?? 0), 0)}/${active.reduce((sum, run) => sum + run.total, 0)} completed`
      : latest ? `Last run ${latest.status} · ${latest.passed} passed · ${latest.failed} failed · ${latest.flaky} flaky · ${latest.skipped} skipped` : undefined;
    if (message !== this.view.message) { this.view.message = message; }
    const hasActiveRun = active.length > 0;
    if (hasActiveRun !== this.lastHasActiveRun) {
      this.lastHasActiveRun = hasActiveRun;
      void vscode.commands.executeCommand('setContext', 'playwrightCodeLensRunner.hasActiveRun', hasActiveRun);
    }
    this.emitter.fire(undefined);
  }

  dispose(): void {
    this.disposed = true;
    if (this.searchTimer) { clearTimeout(this.searchTimer); }
    this.states.clear();
    this.resultNodes = [];
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }
}

function isTestNode(element: ExplorerElement): element is ExplorerTestNode {
  return element.kind === 'file' || element.kind === 'suite' || element.kind === 'test';
}

function resultIcon(status: ExplorerResult['status']): vscode.ThemeIcon {
  const [icon, color] = status === 'running' ? ['sync~spin', 'testing.iconQueued']
    : status === 'passed' ? ['pass', 'testing.iconPassed']
      : status === 'failed' ? ['error', 'testing.iconFailed']
        : status === 'flaky' || status === 'incomplete' ? ['warning', 'testing.iconQueued']
          : status === 'skipped' || status === 'cancelled' ? ['circle-slash', 'testing.iconSkipped']
            : ['circle-outline', 'testing.iconUnset'];
  return new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
}
