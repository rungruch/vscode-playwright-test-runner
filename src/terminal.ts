import * as path from 'path';
import * as vscode from 'vscode';
import { environmentForCli } from './core/cliResolution';
import { RunTarget } from './runTarget';

const terminalTargets = new WeakMap<vscode.Terminal, () => RunTarget | undefined>();

export function registerTerminalTarget(terminal: vscode.Terminal, resolve: () => RunTarget | undefined): void {
  terminalTargets.set(terminal, resolve);
}

export function targetForTerminal(terminal: vscode.Terminal): RunTarget | undefined {
  return terminalTargets.get(terminal)?.();
}

/** Launch argv directly through a bundled Node relay, rather than shell text. */
export function createCliTerminal(target: RunTarget, name: string, args: string[], launcherPath = path.join(__dirname, 'terminalLauncher.cjs')): vscode.Terminal {
  const terminal = vscode.window.createTerminal({
    name,
    cwd: target.cwd,
    shellPath: process.execPath,
    shellArgs: [launcherPath, target.cli.executable, ...target.cli.argsPrefix, ...args],
    env: { ...environmentForCli(target.cli, target.env, { cwd: target.cwd, workspaceFolder: target.workspaceFolder.uri.fsPath }), ELECTRON_RUN_AS_NODE: '1' },
  });
  registerTerminalTarget(terminal, () => target);
  return terminal;
}
