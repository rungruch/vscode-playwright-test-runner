import * as vscode from 'vscode';
import { extractPlaywrightTerminalCommand } from './core/terminalLink';

interface PlaywrightTerminalLink extends vscode.TerminalLink {
  command: string;
}

export function registerTerminalLinkProvider(): vscode.Disposable {
  return vscode.window.registerTerminalLinkProvider({
    provideTerminalLinks(context) {
      const match = extractPlaywrightTerminalCommand(context.line);
      if (!match) {
        return [];
      }
      return [
        {
          startIndex: match.startIndex,
          length: match.length,
          tooltip: `Run ${match.command}`,
          command: match.command,
        },
      ];
    },
    handleTerminalLink(link: PlaywrightTerminalLink) {
      const active = vscode.window.activeTerminal;
      if (active) {
        active.sendText(link.command);
      } else {
        const terminal = vscode.window.createTerminal('Playwright');
        terminal.show();
        terminal.sendText(link.command);
      }
    },
  });
}
