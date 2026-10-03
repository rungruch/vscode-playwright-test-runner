import * as vscode from 'vscode';
import { extractPlaywrightTerminalCommand } from './core/terminalLink';
import { ReportSessionManager } from './reportSession';
import { createCliTerminal, targetForTerminal } from './terminal';

interface PlaywrightTerminalLink extends vscode.TerminalLink {
  command: string;
  args: string[];
  terminal: vscode.Terminal;
}

export function registerTerminalLinkProvider(reportSession: ReportSessionManager): vscode.Disposable {
  return vscode.window.registerTerminalLinkProvider(createTerminalLinkProvider(reportSession));
}

export function createTerminalLinkProvider(
  reportSession: Pick<ReportSessionManager, 'launch'>,
  launch = createCliTerminal,
): vscode.TerminalLinkProvider<PlaywrightTerminalLink> {
  return {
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
          args: match.args,
          terminal: context.terminal,
        },
      ];
    },
    handleTerminalLink(link: PlaywrightTerminalLink) {
      const target = targetForTerminal(link.terminal);
      if (target) {
        if (link.args[0] === 'show-report' && link.args.length <= 2 && !link.args[1]?.startsWith('-')) {
          reportSession.launch(target, link.args[1]);
        } else {
          launch(target, `Playwright: ${link.args[0]}`, link.args).show(true);
        }
      } else if ('pty' in link.terminal.creationOptions) {
        void vscode.window.showInformationMessage('The Playwright configuration for this output is no longer available.');
      } else {
        link.terminal.sendText(link.command);
      }
    },
  };
}
