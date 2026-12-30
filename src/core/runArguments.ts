import * as path from 'path';
import { ForcedBrowser } from './inspectorBrowser';
import { customRunControl, UpdateSourceMethod, validateWorkers, Workers } from './runControls';
import { quoteForTerminal } from './terminalQuote';

/** Builds Playwright CLI arguments for discovery and companion CLI tools. */

export interface RunSelection {
  /** Absolute file paths of selected test files. */
  files: string[];
  /** Escaped title-path regexes for selected tests or suites. */
  titleFilters: string[];
  /** Optional 1-based source line for generated tests sharing a declaration. */
  line?: number;
  /** Exact source locations, used when rerunning failures from multiple declarations. */
  locations?: Array<{ file: string; line: number; column?: number }>;
}

export interface UiArgumentOptions {
  browser?: ForcedBrowser;
  configFile?: string;
  cwd: string;
  projects?: string[];
  extraOptions?: string[];
  /** Named UI profile host; supplied only for explicitly selected profiles. */
  uiHost?: string;
  /** Named UI profile port; supplied only for explicitly selected profiles. */
  uiPort?: number;
  /** Update snapshot expectations during test execution. */
  updateSnapshots?: 'config' | 'all' | 'changed' | 'missing' | 'none' | boolean;
}

export type FlakeLabSizePreset = 'quick' | 'standard' | 'deep' | 'custom';

export interface CompanionArgumentOptions extends UiArgumentOptions {
  headed?: boolean;
  workers?: Workers;
  trace?: string;
  updateSourceMethod?: UpdateSourceMethod;
}

export interface FlakeLabOptions extends UiArgumentOptions {
  repeatEach: number;
  workers: number;
  retries: number;
  trace: string;
  failOnFlakyTests: boolean;
}

export function resolveFlakeLabRepeatEach(
  sizePreset: FlakeLabSizePreset | string | undefined,
  fallbackRepeatEach: number = 10,
): number {
  if (sizePreset === 'quick') {
    return 3;
  }
  if (sizePreset === 'standard') {
    return 10;
  }
  if (sizePreset === 'deep') {
    return 25;
  }
  return fallbackRepeatEach;
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TITLE_SEPARATOR = '\\s+(?:›\\s+)?(?:@\\S+\\s+)*(?:›\\s+)?';

/**
 * Test filter that tolerates Playwright's project/file prefix, title-path
 * separators, and tags appended after the test title.
 */
export function fullTitleFilter(titlePath: string | readonly string[], file: string, rootDir?: string): string {
  return `${filterTitlePath(titlePath, file, rootDir)}(?:\\s+@\\S+)*$`;
}

/** Suite filter that tolerates prefixes/separators and includes descendants. */
export function suiteTitleFilter(titlePath: string | readonly string[], file: string): string {
  return `${filterTitlePath(titlePath, file)}(?:$|${TITLE_SEPARATOR})`;
}

function filterTitlePath(titlePath: string | readonly string[], file: string, rootDir?: string): string {
  const rawTitles = typeof titlePath === 'string' ? [titlePath] : titlePath;
  const portableFile = file.replaceAll('\\', '/');
  const fileName = portableFile.slice(portableFile.lastIndexOf('/') + 1);
  const isFileTitle = (t: string) => {
    if (!t || !t.trim()) {
      return true;
    }
    const norm = t.replaceAll('\\', '/');
    const normBase = norm.slice(norm.lastIndexOf('/') + 1);
    return norm === portableFile || normBase === fileName || norm.endsWith(`/${fileName}`);
  };
  const cleanTitles = rawTitles.filter((t) => !isFileTitle(t));
  const titles = cleanTitles.length > 0 ? cleanTitles : rawTitles.filter((t) => t.length > 0);
  const fileTitle = rootDir ? path.relative(rootDir, file).replaceAll('\\', '/') : fileName;
  const prefix = `(?:^|[\\s/\\\\])${escapeRegExp(fileTitle).replaceAll('/', '[/\\\\]')}${TITLE_SEPARATOR}`;
  return `${prefix}${titles.map(escapeRegExp).join(TITLE_SEPARATOR)}`;
}

/** Arguments for `playwright test --list --reporter=json` discovery. */
export function buildDiscoveryArguments(options: { configFile?: string; cwd?: string; files?: string[] }): string[] {
  const args = ['test', '--list', '--reporter=json'];
  if (options.configFile) {
    args.push('--config', options.configFile);
  }
  for (const file of options.files ?? []) {
    args.push(playwrightFileFilter(file, options.cwd));
  }
  return args;
}

/** Arguments for launching Playwright's interactive UI, optionally scoped. */
export function buildUiArguments(selection: RunSelection, options: UiArgumentOptions): string[] {
  const args = buildInteractiveArguments('--ui', selection, options);
  if (options.uiHost) {
    args.push('--ui-host', options.uiHost);
  }
  if (options.uiPort !== undefined) {
    args.push('--ui-port', String(options.uiPort));
  }
  return args;
}

/** Arguments for launching a scoped test in Playwright Inspector. */
export function buildDebugArguments(selection: RunSelection, options: UiArgumentOptions): string[] {
  return buildInteractiveArguments('--debug', selection, options);
}

/** Arguments for an isolated, JSON-reported companion Flake Lab run. */
export function buildFlakeLabArguments(selection: RunSelection, options: FlakeLabOptions): string[] {
  const args = buildCompanionTestArguments(selection, { ...options, workers: undefined, trace: undefined });
  args.push('--repeat-each', String(options.repeatEach));
  if (!customRunControl(options.extraOptions ?? [], 'workers')) { args.push('--workers', String(options.workers)); }
  args.push('--retries', String(options.retries));
  if (!customRunControl(options.extraOptions ?? [], 'trace')) { args.push('--trace', options.trace); }
  if (options.failOnFlakyTests) {
    args.push('--fail-on-flaky-tests');
  }
  for (const extra of options.extraOptions ?? []) {
    if (extra) {
      args.push(extra);
    }
  }
  return args;
}

/** Structured non-interactive test arguments used by companion CLI runs. */
export function buildCompanionTestArguments(selection: RunSelection, options: CompanionArgumentOptions): string[] {
  const args = ['test'];
  if (options.configFile) {
    args.push('--config', options.configFile);
  }
  for (const file of selection.locations ? [] : selection.files) {
    const filter = playwrightFileFilter(file, options.cwd);
    args.push(selection.line ? `${filter}:${selection.line}` : filter);
  }
  for (const location of selection.locations ?? []) {
    const filter = playwrightFileFilter(location.file, options.cwd);
    args.push(`${filter}:${location.line}${location.column ? `:${location.column}` : ''}`);
  }
  if (options.browser) {
    args.push(`--browser=${options.browser}`);
  }
  for (const project of options.projects ?? []) {
    if (project) {
      args.push('--project', project);
    }
  }
  if (selection.titleFilters.length > 0) {
    args.push('--grep', combineFilters(selection.titleFilters));
  }
  const custom = (flag: Parameters<typeof customRunControl>[1]) => customRunControl(options.extraOptions ?? [], flag);
  if (options.headed && !custom('headed')) { args.push('--headed'); }
  const workers = validateWorkers(options.workers);
  if (workers && workers !== 'config' && !custom('workers')) { args.push('--workers', workers); }
  if (options.trace && !custom('trace')) { args.push('--trace', options.trace); }
  if (options.updateSourceMethod && options.updateSourceMethod !== 'config' && !custom('updateSourceMethod')) {
    args.push('--update-source-method', options.updateSourceMethod);
  }
  if (options.updateSnapshots === true && !custom('updateSnapshots')) {
    args.push('--update-snapshots');
  } else if (typeof options.updateSnapshots === 'string' && options.updateSnapshots !== 'config' && !custom('updateSnapshots')) {
    args.push(`--update-snapshots=${options.updateSnapshots}`);
  }
  return args;
}

/** Target-scoped UI mode for uncommitted changes or a Git comparison ref. */
export function buildChangedUiArguments(options: UiArgumentOptions, ref?: string): string[] {
  const args = buildUiArguments({ files: [], titleFilters: [] }, options);
  args.push('--only-changed');
  if (ref) {
    args.push(ref);
  }
  return args;
}

/** Target-scoped UI mode using Playwright's persisted last-run data. */
export function buildLastFailedUiArguments(options: UiArgumentOptions): string[] {
  const args = buildUiArguments({ files: [], titleFilters: [] }, options);
  args.push('--last-failed');
  return args;
}

/** Tag grep is intentionally a single validated argv token, never shell text. */
export function buildTagArguments(
  mode: 'ui' | 'debug',
  tag: string,
  options: UiArgumentOptions,
): string[] {
  const filter = `(?:^|\\s)${escapeRegExp(tag)}(?=\\s|$)`;
  return mode === 'ui'
    ? buildUiArguments({ files: [], titleFilters: [filter] }, options)
    : buildDebugArguments({ files: [], titleFilters: [filter] }, options);
}

function buildInteractiveArguments(
  mode: '--ui' | '--debug',
  selection: RunSelection,
  options: UiArgumentOptions,
): string[] {
  const args = ['test', mode];
  if (options.configFile) {
    args.push('--config', options.configFile);
  }
  // Keep positional file filters ahead of variadic CLI options such as
  // `--project <project-name...>`, otherwise Playwright can consume a trailing
  // `file:line` filter as another option value.
  for (const file of selection.files) {
    const fileFilter = playwrightFileFilter(file, options.cwd);
    args.push(selection.line ? `${fileFilter}:${selection.line}` : fileFilter);
  }
  if (options.browser) {
    args.push('--browser', options.browser);
  }
  for (const project of options.projects ?? []) {
    if (project) {
      args.push('--project', project);
    }
  }
  for (const extra of options.extraOptions ?? []) {
    if (extra) {
      args.push(extra);
    }
  }
  if (selection.titleFilters.length > 0) {
    args.push('--grep', combineFilters(selection.titleFilters));
  }
  if (options.updateSnapshots === true) {
    args.push('--update-snapshots');
  } else if (typeof options.updateSnapshots === 'string' && options.updateSnapshots !== 'config') {
    args.push(`--update-snapshots=${options.updateSnapshots}`);
  }
  return args;
}

export function combineFilters(filters: string[]): string {
  if (filters.length === 1) {
    return filters[0];
  }
  return filters.map((f) => `(?:${f})`).join('|');
}

const PATH_SEPARATOR_PATTERN = '[/\\\\]';

/** Show a standalone Playwright command without the extension host or its private reporters. */
export function companionCommandPreview(args: readonly string[], cwd: string, workspace: string): string {
  const preview = [...args];
  let firstFile = 1;
  if (preview[1] === '--config' && preview[2]) {
    preview[2] = path.relative(cwd, preview[2]) || '.';
    firstFile = 3;
  }
  // Playwright matches absolute paths. Use the workspace-relative suffix even
  // when the config lives in a sibling directory and "../tests" would fail.
  const prefix = playwrightFileFilter(workspace).slice(0, -1);
  for (let i = firstFile; preview[i]?.startsWith('^'); i++) {
    if (preview[i].startsWith(prefix + PATH_SEPARATOR_PATTERN)) {
      preview[i] = preview[i].slice(prefix.length);
    }
    if (process.platform !== 'win32') {
      preview[i] = preview[i].replaceAll(PATH_SEPARATOR_PATTERN, '/');
    }
  }
  return quoteForTerminal('npx', ['playwright', ...preview]);
}

/** Playwright matches positional regexes against the entire absolute test path. */
function playwrightFileFilter(file: string, cwd = process.cwd()): string {
  const absolute = path.isAbsolute(file) || path.win32.isAbsolute(file) ? file : path.resolve(cwd, file);
  const portable = escapeRegExp(absolute.replaceAll('\\', '/')).replaceAll('/', PATH_SEPARATOR_PATTERN);
  return `^${portable}$`;
}
