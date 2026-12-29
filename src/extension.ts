import * as vscode from 'vscode';
import { ArtifactService } from './artifactService';
import { registerCodeLensSupport } from './codeLens';
import { registerCommands } from './commands';
import { CompanionCliRunner } from './companionRunner';
import { DiscoveryService } from './discoveryService';
import { InteractiveSessionManager } from './interactiveSessions';
import { ProjectPicker } from './projectPicker';
import { ReportSessionManager } from './reportSession';
import { PlaywrightDiagnosticsManager } from './diagnostics';
import { ExecutionDecorationsManager } from './executionDecorations';
import { PlaywrightSidebar } from './sidebar';
import { registerTerminalLinkProvider } from './terminalLinkProvider';
import { PlaywrightTestExplorer } from './testExplorer';
import { SidebarControls } from './sidebarControls';

export interface ExtensionApi {
  discovery: DiscoveryService;
  projects: ProjectPicker;
  runner: CompanionCliRunner;
  artifacts: ArtifactService;
  explorer: PlaywrightTestExplorer;
  diagnostics: PlaywrightDiagnosticsManager;
  controls: SidebarControls;
}

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi | undefined> {
  if (!vscode.workspace.isTrusted) {
    return undefined;
  }

  const discovery = new DiscoveryService(context);
  const projects = new ProjectPicker(context, discovery);
  const executionDecorations = new ExecutionDecorationsManager();
  const runner = new CompanionCliRunner(context, executionDecorations,
    (run) => discovery.currentTargets.find((target) => target.id === run.targetId));
  const artifacts = new ArtifactService();
  const sessions = new InteractiveSessionManager();
  const reportSession = new ReportSessionManager();
  const sidebar = new PlaywrightSidebar(context, runner, artifacts, sessions, reportSession);
  const explorer = new PlaywrightTestExplorer(context, discovery, runner, sidebar);
  const controls = new SidebarControls(context, explorer, discovery);
  const diagnostics = new PlaywrightDiagnosticsManager();
  const terminalLinks = registerTerminalLinkProvider(reportSession);

  discovery.onDidDiscover((e) => {
    diagnostics.updateFromDiscovery(e.target, e.model, e.error, e.scopeFile);
  });

  context.subscriptions.push(controls, explorer, discovery, runner, executionDecorations, artifacts, sessions, reportSession, diagnostics, terminalLinks);
  registerCommands({ context, discovery, projects, runner, artifacts, sessions, reportSession, sidebar, explorer });
  registerCodeLensSupport(context, discovery, runner);

  void explorer.initialize();
  return { discovery, projects, runner, artifacts, explorer, diagnostics, controls };
}

export function deactivate(): void {
  // Disposables registered on the extension context are cleaned up by VS Code.
}
