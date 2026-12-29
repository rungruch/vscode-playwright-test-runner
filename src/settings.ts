import * as vscode from 'vscode';
import { UiProfile } from './core/companionTypes';
import { normalizeUiProfiles } from './core/uiProfiles';
import { BrowserPreference, isBrowserPreference } from './core/inspectorBrowser';
import { FlakeLabSizePreset, resolveFlakeLabRepeatEach } from './core/runArguments';
import { SnapshotMode, UpdateSourceMethod, validateWorkers } from './core/runControls';

/** Public configuration namespace for the extension. */
export const SETTINGS_NAMESPACE = 'playwrightCodeLensRunner';

const DEFAULT_CODE_LENS_PATTERN = '**/*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}';

export type CodeLensLayout = 'full' | 'compact' | 'companion-only' | 'custom';
export type CodeLensDensity = 'standard' | 'short' | 'icon-only';
export type CodeLensAction = 'run' | 'inspect' | 'ui' | 'config' | 'cases' | 'more' | 'companionRun' | 'flake';
export type CompanionShowCliOutput = 'on-run' | 'on-failure' | 'never';
export type InspectorBrowser = BrowserPreference;
export { FlakeLabSizePreset };

const ACTIONS_BY_KIND: Record<'file' | 'suite' | 'test', readonly CodeLensAction[]> = {
  file: ['run', 'ui', 'config', 'more', 'companionRun', 'flake'],
  suite: ['run', 'inspect', 'ui', 'more', 'companionRun', 'flake'],
  test: ['run', 'inspect', 'ui', 'cases', 'more', 'companionRun', 'flake'],
};
const FULL_FILE_ACTIONS: readonly CodeLensAction[] = ['run', 'ui', 'config', 'more'];
const FULL_SUITE_ACTIONS: readonly CodeLensAction[] = ['run', 'inspect', 'ui', 'more'];
const FULL_TEST_ACTIONS: readonly CodeLensAction[] = ['run', 'inspect', 'ui', 'cases', 'more'];
const COMPACT_ACTIONS: readonly CodeLensAction[] = ['run', 'more'];
const COMPANION_ONLY_FILE_ACTIONS: readonly CodeLensAction[] = ['run', 'ui', 'flake', 'config', 'more'];
const COMPANION_ONLY_SUITE_ACTIONS: readonly CodeLensAction[] = ['run', 'inspect', 'ui', 'flake', 'more'];
const COMPANION_ONLY_TEST_ACTIONS: readonly CodeLensAction[] = ['run', 'inspect', 'ui', 'flake', 'cases', 'more'];

/**
 * Reads `playwrightCodeLensRunner.*` settings. Empty strings, arrays and
 * objects resolve to automatic detection or documented defaults.
 */
export class Settings {
  constructor(private readonly resource?: vscode.Uri) {}

  private configuration(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(SETTINGS_NAMESPACE, this.resource);
  }

  /** Explicit config file list, or undefined for automatic discovery. */
  get configFiles(): string[] | undefined {
    const files = this.configuration().get<string[]>('configFiles', []);
    return files.length > 0 ? files : undefined;
  }

  get cliExecutable(): string | undefined {
    const executable = this.configuration().get<string>('cli.executable', '');
    return executable.trim().length > 0 ? executable : undefined;
  }

  get cliArguments(): string[] {
    return this.configuration().get<string[]>('cli.arguments', []);
  }

  /** Working directory override, or undefined for the config directory. */
  get workingDirectory(): string | undefined {
    const directory = this.configuration().get<string>('workingDirectory', '');
    return directory.trim().length > 0 ? directory : undefined;
  }

  get runOptions(): string[] {
    return this.configuration().get<string[]>('runOptions', []);
  }

  /** Default browser preference; mode overrides are independent. */
  get browser(): BrowserPreference {
    const value = this.configuration().get<string>('browser', 'config');
    return value && isBrowserPreference(value) ? value : 'config';
  }

  private modeBrowser(key: string): BrowserPreference {
    const configuration = this.configuration();
    const inspected = configuration.inspect<string>(key);
    const explicit = inspected && [inspected.workspaceFolderLanguageValue, inspected.workspaceLanguageValue,
      inspected.globalLanguageValue, inspected.workspaceFolderValue, inspected.workspaceValue, inspected.globalValue]
      .some((value) => value !== undefined);
    const value = explicit ? configuration.get<string>(key) : this.browser;
    return value && isBrowserPreference(value) ? value : 'config';
  }

  /** Browser/project override applied to Playwright Inspector commands. */
  get inspectorBrowser(): InspectorBrowser {
    return this.modeBrowser('inspector.browser');
  }

  get companionShowCliOutput(): CompanionShowCliOutput {
    const value = this.configuration().get<string>('companion.showCliOutput', 'on-run');
    return value === 'on-failure' || value === 'never' ? value : 'on-run';
  }

  get companionBrowser(): BrowserPreference {
    return this.modeBrowser('companion.browser');
  }

  get companionHeaded(): boolean { return this.configuration().get<boolean>('companion.headed', false); }

  get companionWorkers(): string { return validateWorkers(this.configuration().get<unknown>('companion.workers', 'config')) ?? 'config'; }

  get companionOpenTraceOnFailure(): boolean { return this.configuration().get<boolean>('companion.openTraceOnFailure', false); }

  get updateSnapshots(): SnapshotMode {
    const value = this.configuration().get<SnapshotMode>('updateSnapshots', 'config');
    return ['config', 'all', 'changed', 'missing', 'none'].includes(value) ? value : 'config';
  }

  get updateSourceMethod(): UpdateSourceMethod {
    const value = this.configuration().get<UpdateSourceMethod>('updateSourceMethod', 'config');
    return ['config', 'patch', '3way', 'overwrite'].includes(value) ? value : 'config';
  }

  get flakeLabBrowser(): BrowserPreference {
    return this.modeBrowser('flakeLab.browser');
  }

  get discoveryWatchPatterns(): string[] {
    return this.configuration().get<string[]>('discovery.watchPatterns', [])
      .filter((pattern) => typeof pattern === 'string' && pattern.trim().length > 0);
  }

  get codeLensAllowUnverifiedTests(): boolean {
    return this.configuration().get<boolean>('codeLens.allowUnverifiedTests', false);
  }

  get flakeLabSize(): FlakeLabSizePreset {
    const value = this.configuration().get<string>('flakeLab.size', 'standard');
    return value === 'quick' || value === 'deep' || value === 'custom' ? value : 'standard';
  }

  get flakeLabMaxScopeTests(): number {
    const value = this.configuration().get<number>('flakeLab.maxScopeTests', 15);
    return Number.isInteger(value) && value >= 0 ? value : 15;
  }

  get environment(): Record<string, string> {
    return this.configuration().get<Record<string, string>>('environment', {});
  }

  get flakeLabRepeatEach(): number {
    return positiveInteger(this.configuration().get<number>('flakeLab.repeatEach', 10), 10);
  }

  get flakeLabWorkers(): number {
    return positiveInteger(this.configuration().get<number>('flakeLab.workers', 1), 1);
  }

  get flakeLabRetries(): number {
    return clampInteger(this.configuration().get<number>('flakeLab.retries', 1), 0, 5, 1);
  }

  get flakeLabTrace(): string {
    const trace = this.configuration().get<string>('flakeLab.trace', 'on');
    return ['on', 'off', 'retain-on-failure', 'on-first-retry', 'on-all-retries'].includes(trace) ? trace : 'on';
  }

  get flakeLabFailOnFlakyTests(): boolean {
    return this.configuration().get<boolean>('flakeLab.failOnFlakyTests', true);
  }

  resolvedFlakeLabRepeatEach(sizeOverride?: string): number {
    return resolveFlakeLabRepeatEach(sizeOverride ?? this.flakeLabSize, this.flakeLabRepeatEach);
  }

  get uiProfiles(): UiProfile[] {
    return normalizeUiProfiles(this.configuration().get<unknown>('ui.profiles', []));
  }

  get uiDefaultProfile(): string | undefined {
    const value = this.configuration().get<string>('ui.defaultProfile', '').trim();
    return value || undefined;
  }

  get sidebarAutoFocus(): boolean {
    return this.configuration().get<boolean>('sidebar.autoFocus', true);
  }

  get sidebarRunsEnabled(): boolean {
    return this.configuration().get<boolean>('sidebar.runsEnabled', true);
  }

  get sidebarHistorySize(): number {
    return clampInteger(this.configuration().get<number>('sidebar.historySize', 3), 1, 10, 3);
  }

  get artifactScanDirectories(): string[] {
    const directories = this.configuration().get<unknown>('artifacts.scanDirectories', [
      'playwright-report', 'blob-report', 'test-results',
    ]);
    if (!Array.isArray(directories)) {
      return ['playwright-report', 'blob-report', 'test-results'];
    }
    return directories.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  }

  get codeLensEnabled(): boolean {
    return this.configuration().get<boolean>('codeLens.enabled', true);
  }

  get codeLensPattern(): string {
    const pattern = this.configuration().get<string>('codeLens.pattern', '');
    return pattern.length > 0 ? pattern : DEFAULT_CODE_LENS_PATTERN;
  }

  get codeLensLayout(): CodeLensLayout {
    const layout = this.configuration().get<string>('codeLens.layout', 'full');
    return layout === 'compact' || layout === 'companion-only' || layout === 'custom' ? layout : 'full';
  }

  get codeLensDensity(): CodeLensDensity {
    const density = this.configuration().get<string>('codeLens.density', 'standard');
    return density === 'short' || density === 'icon-only' ? density : 'standard';
  }

  get codeLensShowLastRunStatus(): boolean {
    return this.configuration().get<boolean>('codeLens.showLastRunStatus', true);
  }

  get codeLensShowRunningStatus(): boolean {
    return this.configuration().get<boolean>('codeLens.showRunningStatus', true);
  }

  get codeLensFastStaticDiscovery(): boolean {
    return this.configuration().get<boolean>('codeLens.fastStaticDiscovery', true);
  }

  codeLensActions(kind: 'file' | 'suite' | 'test'): CodeLensAction[] {
    if (this.codeLensLayout === 'compact') {
      return [...COMPACT_ACTIONS];
    }
    if (this.codeLensLayout === 'companion-only') {
      return kind === 'file'
        ? [...COMPANION_ONLY_FILE_ACTIONS]
        : kind === 'suite'
          ? [...COMPANION_ONLY_SUITE_ACTIONS]
          : [...COMPANION_ONLY_TEST_ACTIONS];
    }
    if (this.codeLensLayout === 'full') {
      return kind === 'file' ? [...FULL_FILE_ACTIONS] : kind === 'suite' ? [...FULL_SUITE_ACTIONS] : [...FULL_TEST_ACTIONS];
    }
    const setting = kind === 'file' ? 'codeLens.fileActions' : kind === 'suite' ? 'codeLens.suiteActions' : 'codeLens.testActions';
    const configured = this.configuration().get<string[]>(setting, []);
    const allowed = ACTIONS_BY_KIND[kind];
    return [...new Set(configured.map((action) => action === 'companionRun' ? 'run' : action).filter((action): action is CodeLensAction => (
      isCodeLensAction(action) && allowed.includes(action)
    )))];
  }
}

function isCodeLensAction(value: string): value is CodeLensAction {
  return value === 'run'
    || value === 'inspect'
    || value === 'ui'
    || value === 'config'
    || value === 'cases'
    || value === 'more'
    || value === 'companionRun'
    || value === 'flake';
}

function positiveInteger(value: number, fallback: number): number {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function clampInteger(value: number, minimum: number, maximum: number, fallback: number): number {
  return Number.isInteger(value) && value >= minimum && value <= maximum ? value : fallback;
}
