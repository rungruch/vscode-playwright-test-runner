import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { customRunControl, ControlledFlag, validateWorkers } from './core/runControls';
import { QuickSetting, sidebarMessage, SidebarMessage } from './core/sidebarMessages';
import { supportsSnapshotUpdateModes, supportsUpdateSourceMethod } from './core/version';
import { DiscoveryService } from './discoveryService';
import { installBrowsers } from './installer';
import { RunTarget, targetLabel } from './runTarget';
import { SETTINGS_NAMESPACE, Settings } from './settings';
import { PlaywrightTestExplorer } from './testExplorer';

const FLAGS: Partial<Record<QuickSetting, ControlledFlag>> = {
  'companion.headed': 'headed', 'companion.workers': 'workers', 'companion.openTraceOnFailure': 'trace',
  updateSnapshots: 'updateSnapshots', updateSourceMethod: 'updateSourceMethod',
  'flakeLab.workers': 'workers',
};

/** Two lightweight controls views; the inventory and results stay in the native tree. */
export class SidebarControls implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly views = new Set<vscode.WebviewView>();
  private workspaceChoice: string | undefined;

  constructor(private readonly context: vscode.ExtensionContext, private readonly explorer: PlaywrightTestExplorer,
    private readonly discovery: DiscoveryService) {
    for (const panel of ['browse', 'settings'] as const) {
      const provider: vscode.WebviewViewProvider = { resolveWebviewView: (view) => this.resolve(view, panel) };
      this.disposables.push(vscode.window.registerWebviewViewProvider(
        `playwrightCodeLensRunner.${panel}View`, provider, { webviewOptions: { retainContextWhenHidden: true } }));
    }
    this.disposables.push(explorer.onDidChangeBrowseState(() => this.sync()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(SETTINGS_NAMESPACE)) { this.sync(); }
      }), vscode.workspace.onDidChangeWorkspaceFolders(() => this.sync()));
  }

  private get selectedTarget(): RunTarget | undefined {
    return this.discovery.currentTargets.find((target) => target.id === this.explorer.browseState.selectedTargetId);
  }

  get workspaceFolder(): vscode.WorkspaceFolder | undefined {
    return this.selectedTarget?.workspaceFolder
      ?? vscode.workspace.workspaceFolders?.find((folder) => folder.uri.toString() === this.workspaceChoice)
      ?? vscode.workspace.workspaceFolders?.[0];
  }

  get state() {
    const browse = this.explorer.browseState;
    const folder = this.workspaceFolder;
    const settings = new Settings(folder?.uri);
    const targets = this.selectedTarget ? [this.selectedTarget] : this.discovery.currentTargets
      .filter((target) => target.workspaceFolder.uri.toString() === folder?.uri.toString()
        && browse.configs.some((config) => config.id === target.id));
    const versionKnown = targets.length > 0 && targets.every((target) => Boolean(this.discovery.versionFor(target.id)));
    const supportsSnapshots = versionKnown && targets.every((target) => supportsSnapshotUpdateModes(this.discovery.versionFor(target.id)!));
    const supportsSource = versionKnown && targets.every((target) => supportsUpdateSourceMethod(this.discovery.versionFor(target.id)!));
    const custom = Object.entries(FLAGS).filter(([, flag]) => customRunControl(settings.runOptions, flag!)).map(([key]) => key);
    return { browse, scope: folder?.name ?? 'No workspace folder', workspaceUri: folder?.uri.toString(),
      workspaces: (vscode.workspace.workspaceFolders ?? []).map((root) => ({ uri: root.uri.toString(), name: root.name })),
      selectWorkspace: !browse.selectedTargetId && (vscode.workspace.workspaceFolders?.length ?? 0) > 1,
      available: Boolean(folder), supportsSnapshots, supportsSource, versionKnown,
      traceAvailable: settings.sidebarRunsEnabled, custom,
      values: {
        'companion.headed': settings.companionHeaded, 'companion.workers': settings.companionWorkers,
        'companion.openTraceOnFailure': settings.companionOpenTraceOnFailure,
        updateSnapshots: settings.updateSnapshots, updateSourceMethod: settings.updateSourceMethod,
        'flakeLab.workers': settings.flakeLabWorkers,
      },
    };
  }

  private resolve(view: vscode.WebviewView, panel: 'browse' | 'settings'): void {
    const assets = vscode.Uri.joinPath(this.context.extensionUri, 'public');
    view.webview.options = { enableScripts: true, localResourceRoots: [assets] };
    view.webview.html = controlsHtml(view.webview, assets, panel);
    this.views.add(view);
    const receive = view.webview.onDidReceiveMessage((value: unknown) => {
      const message = sidebarMessage(value);
      if (message) { void this.handleMessage(message).catch((error: unknown) => {
        void view.webview.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error),
          key: message.type === 'setting' ? message.key : undefined });
      }); }
    });
    const visible = view.onDidChangeVisibility(() => this.sync());
    view.onDidDispose(() => { this.views.delete(view); receive.dispose(); visible.dispose(); });
    this.sync();
  }

  /** Shared typed entry point also used by extension tests. Runtime input is allowlisted above. */
  async handleMessage(message: SidebarMessage): Promise<void> {
    if (message.type === 'ready') { this.sync(); }
    else if (message.type === 'config') { await this.explorer.selectConfig(message.targetId || undefined); }
    else if (message.type === 'search') { this.explorer.setSearch(message.query); }
    else if (message.type === 'workspace') {
      if (vscode.workspace.workspaceFolders?.some((folder) => folder.uri.toString() === message.uri)) {
        this.workspaceChoice = message.uri;
        this.sync();
      }
    } else if (message.type === 'setting') { await this.updateSetting(message.key, message.value); }
    else if (message.action === 'settings') { await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:rungruch.playwright-codelens-runner ${SETTINGS_NAMESPACE}`); }
    else if (message.action === 'refresh') { await this.explorer.refresh(this.explorer.browseState.selectedTargetId); }
    else {
      const target = this.selectedTarget ?? await this.pickTarget();
      if (!target) { return; }
      if (message.action === 'install') { await installBrowsers(target); }
      else { this.discovery.showDiagnostics(target.id); }
    }
  }

  private async updateSetting(key: QuickSetting, value: string | number | boolean): Promise<void> {
    const folder = this.workspaceFolder;
    if (!folder) { return; }
    const state = this.state;
    if (state.custom.includes(key)) { throw new Error('Configured through custom CLI arguments. Change runOptions in Settings.'); }
    if (key === 'companion.workers') {
      const workers = validateWorkers(value);
      if (!workers) { throw new Error('Use Config, a positive integer, or a percentage such as 50%.'); }
      value = workers === 'config' || workers.endsWith('%') ? workers : Number(workers);
    } else if (key === 'flakeLab.workers') {
      const workers = validateWorkers(value);
      if (!workers || workers === 'config' || workers.endsWith('%')) { throw new Error('Use a positive integer for Flake Lab workers.'); }
      value = Number(workers);
    } else if (key === 'updateSnapshots') {
      if (!['config', 'none', 'all', 'changed', 'missing'].includes(String(value))) { throw new Error('Invalid snapshot mode.'); }
      if (value !== 'config' && !state.supportsSnapshots) { throw new Error('Explicit snapshot modes require Playwright 1.50 or newer.'); }
    } else if (key === 'updateSourceMethod') {
      if (!['config', 'patch', '3way', 'overwrite'].includes(String(value))) { throw new Error('Invalid update method.'); }
      if (value !== 'config' && !state.supportsSource) { throw new Error('Update methods require Playwright 1.50 or newer.'); }
    } else if (typeof value !== 'boolean') { throw new Error('Expected a checkbox value.'); }
    if (key === 'companion.openTraceOnFailure' && !state.traceAvailable) { throw new Error('Enable managed result capture in Settings to open traces automatically.'); }
    await vscode.workspace.getConfiguration(SETTINGS_NAMESPACE, folder.uri).update(key, value, vscode.ConfigurationTarget.WorkspaceFolder);
    this.sync();
  }

  private async pickTarget(): Promise<RunTarget | undefined> {
    const ids = new Set(this.explorer.browseState.configs.map((config) => config.id));
    const picked = await vscode.window.showQuickPick(this.discovery.currentTargets.filter((target) => ids.has(target.id))
      .map((target) => ({ label: targetLabel(target), description: target.workspaceFolder.name, target })),
    { title: 'Playwright Config', placeHolder: 'Choose the config for this action', matchOnDescription: true });
    return picked?.target;
  }

  private sync(): void {
    if (!this.views.size) { return; }
    const state = this.state;
    for (const view of this.views) { void view.webview.postMessage({ type: 'state', ...state }); }
  }

  dispose(): void { for (const disposable of this.disposables) { disposable.dispose(); } this.views.clear(); }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

function controlsHtml(webview: vscode.Webview, assets: vscode.Uri, panel: 'browse' | 'settings'): string {
  const nonce = randomBytes(16).toString('hex');
  const css = escapeHtml(webview.asWebviewUri(vscode.Uri.joinPath(assets, 'sidebar-controls.css')).toString());
  const script = escapeHtml(webview.asWebviewUri(vscode.Uri.joinPath(assets, 'sidebar-controls.js')).toString());
  const checkbox = (key: QuickSetting, label: string) => `<div class="control" data-key="${key}"><label class="check"><input id="${key}" type="checkbox">${label}</label><small></small></div>`;
  const select = (key: QuickSetting, label: string, choices: string[][]) => `<div class="control" data-key="${key}"><label for="${key}">${label}</label><select id="${key}">${choices.map(([value, title]) => `<option value="${value}">${title}</option>`).join('')}</select><small></small></div>`;
  const workers = (key: QuickSetting, label: string, placeholder: string) => `<div class="control" data-key="${key}"><label for="${key}">${label}</label><input id="${key}" type="text" autocomplete="off" placeholder="${placeholder}" aria-describedby="${key}-error"><small id="${key}-error" aria-live="polite"></small></div>`;
  const contents = panel === 'browse' ? `<label for="config">Config</label><select id="config" aria-label="Test Explorer Config"></select>
    <label class="sr-only" for="search">Search tests</label><input id="search" type="search" placeholder="Filter tests, !exclude, @tag" autocomplete="off" maxlength="4096" aria-describedby="count">
    <div id="count" role="status" aria-live="polite"></div>`
    : `<div class="scope">Workspace folder: <strong id="scope"></strong></div><label id="workspace-label" for="workspace">Save settings to</label><select id="workspace"></select>
    ${checkbox('companion.headed', 'Show browser')}
    ${workers('companion.workers', 'Workers', 'config, 2, or 50%')}
    ${checkbox('companion.openTraceOnFailure', 'Open trace after failure')}
    ${select('updateSnapshots', 'Update snapshots', [['config', 'Config'], ['none', 'None'], ['all', 'All'], ['changed', 'Changed'], ['missing', 'Missing']])}
    <details><summary>Advanced</summary>${select('updateSourceMethod', 'Update method', [['config', 'Config'], ['patch', 'Patch'], ['3way', '3-way'], ['overwrite', 'Overwrite']])}</details>
    <details><summary>Flake Lab</summary>${workers('flakeLab.workers', 'Flake Lab workers', '1')}<p class="hint">Independent of regular run workers.</p></details>
    <details><summary>Maintenance</summary><button data-action="refresh">Refresh Tests</button><button data-action="install">Install Browsers</button><button data-action="diagnostics">Discovery Details</button></details>
    <button class="link" data-action="settings">Open Settings</button>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${escapeHtml(webview.cspSource)}; script-src 'nonce-${nonce}';">
    <link rel="stylesheet" href="${css}"></head><body data-panel="${panel}"><main>${contents}<div id="error" role="alert"></div></main>
    <script nonce="${nonce}" src="${script}"></script></body></html>`;
}
