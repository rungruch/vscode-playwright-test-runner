import * as vscode from 'vscode';
import {
  buildInstallBrowsersCommand,
  buildInstallPlaywrightCommand,
} from './core/installCommands';
import { detectPackageManager } from './core/packageManager';
import { RunTarget } from './runTarget';
import { createCliTerminal } from './terminal';

const chromiumItem: vscode.QuickPickItem = {
  label: 'Chromium',
  picked: true,
  description: '— powers Google Chrome, Microsoft Edge, etc\u2026',
};

const firefoxItem: vscode.QuickPickItem = {
  label: 'Firefox',
  picked: true,
  description: '— powers Mozilla Firefox',
};

const webkitItem: vscode.QuickPickItem = {
  label: 'WebKit',
  picked: true,
  description: '— powers Apple Safari',
};

const installDepsItem: vscode.QuickPickItem = {
  label: 'Install system dependencies',
  picked: process.platform === 'linux',
  description: '— installs OS-level library dependencies (--with-deps)',
};

const useJavaScriptItem: vscode.QuickPickItem = {
  label: 'Use JavaScript',
  picked: false,
  description: '— use JavaScript instead of TypeScript',
};

const addActionItem: vscode.QuickPickItem = {
  label: 'Add GitHub Actions workflow',
  picked: true,
  description: '— generates CI workflow file',
};

function resolveWorkspaceFolder(target?: vscode.WorkspaceFolder | vscode.Uri): vscode.WorkspaceFolder | undefined {
  if (target && 'uri' in target) {
    return target;
  }
  if (target && 'scheme' in target) {
    return vscode.workspace.getWorkspaceFolder(target) ?? vscode.workspace.workspaceFolders?.[0];
  }
  return vscode.workspace.workspaceFolders?.[0];
}

export async function installBrowsers(target?: vscode.WorkspaceFolder | vscode.Uri | RunTarget): Promise<void> {
  const cliTarget = target && 'cli' in target ? target : undefined;
  const folder = cliTarget?.workspaceFolder ?? resolveWorkspaceFolder(target as vscode.WorkspaceFolder | vscode.Uri | undefined);
  if (!folder) {
    void vscode.window.showErrorMessage('Please open a workspace folder to install Playwright browsers.');
    return;
  }

  const items: vscode.QuickPickItem[] = [
    { label: 'Select browsers to install', kind: vscode.QuickPickItemKind.Separator },
    chromiumItem,
    firefoxItem,
    webkitItem,
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    installDepsItem,
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Install Playwright Browsers',
    canPickMany: true,
  });

  if (!picked || picked.length === 0) {
    return;
  }

  const browsers: ('chromium' | 'firefox' | 'webkit')[] = [];
  if (picked.includes(chromiumItem)) {
    browsers.push('chromium');
  }
  if (picked.includes(firefoxItem)) {
    browsers.push('firefox');
  }
  if (picked.includes(webkitItem)) {
    browsers.push('webkit');
  }

  const withDeps = picked.includes(installDepsItem);
  if (cliTarget) {
    createCliTerminal(cliTarget, 'Playwright Installation', ['install', ...browsers, ...(withDeps ? ['--with-deps'] : [])]).show();
    return;
  }
  const packageManager = detectPackageManager(folder.uri.fsPath);
  const command = buildInstallBrowsersCommand({
    packageManager,
    browsers,
    withDeps,
  });

  const terminal = vscode.window.createTerminal({
    name: 'Playwright Installation',
    cwd: folder.uri.fsPath,
  });
  terminal.show();
  terminal.sendText(command, true);
}

export async function installPlaywright(target?: vscode.WorkspaceFolder | vscode.Uri): Promise<void> {
  const folder = resolveWorkspaceFolder(target);
  if (!folder) {
    void vscode.window.showErrorMessage('Please open a workspace folder to initialize Playwright.');
    return;
  }

  const items: vscode.QuickPickItem[] = [
    { label: 'Select browsers to install', kind: vscode.QuickPickItemKind.Separator },
    chromiumItem,
    firefoxItem,
    webkitItem,
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    useJavaScriptItem,
    addActionItem,
    installDepsItem,
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Initialize Playwright Project',
    canPickMany: true,
  });

  if (!picked) {
    return;
  }

  const browsers: ('chromium' | 'firefox' | 'webkit')[] = [];
  if (picked.includes(chromiumItem)) {
    browsers.push('chromium');
  }
  if (picked.includes(firefoxItem)) {
    browsers.push('firefox');
  }
  if (picked.includes(webkitItem)) {
    browsers.push('webkit');
  }

  const packageManager = detectPackageManager(folder.uri.fsPath);
  const command = buildInstallPlaywrightCommand({
    packageManager,
    browsers,
    lang: picked.includes(useJavaScriptItem) ? 'js' : 'ts',
    gha: picked.includes(addActionItem),
    installDeps: picked.includes(installDepsItem),
  });

  const terminal = vscode.window.createTerminal({
    name: 'Playwright Installation',
    cwd: folder.uri.fsPath,
  });
  terminal.show();
  terminal.sendText(command, true);
}

let lastNotificationTime = 0;
const NOTIFICATION_DEBOUNCE_MS = 10_000;

export async function notifyMissingBrowser(folder?: vscode.WorkspaceFolder): Promise<void> {
  const now = Date.now();
  if (now - lastNotificationTime < NOTIFICATION_DEBOUNCE_MS) {
    return;
  }
  lastNotificationTime = now;

  const action = await vscode.window.showErrorMessage(
    'Playwright browser binaries are missing for this project.',
    'Install Browsers',
    'Dismiss',
  );

  if (action === 'Install Browsers') {
    await installBrowsers(folder);
  }
}
