import * as path from 'path';
import { JsonReport, JsonSpec, JsonSuite } from './jsonReport';
import {
  DiscoveredConfig,
  DiscoveredFile,
  DiscoveredLocation,
  DiscoveredSuite,
  DiscoveredTest,
} from './model';

/**
 * Parse a dedicated reporter file strictly. Only legacy stdout may contain
 * package manager banners or config logs around the JSON document.
 */
export function parseDiscoveryOutput(
  output: string,
  base: { id: string; cwd: string; configFile?: string },
  source: 'file' | 'stdout' = 'stdout',
): DiscoveredConfig {
  const report = source === 'file' ? parseReport(output) : extractJson(output);
  const config: DiscoveredConfig = {
    id: base.id,
    cwd: base.cwd,
    configFile: base.configFile,
    rootDir: path.resolve(base.cwd),
    projects: [],
    files: [],
    errors: [],
    structuredErrors: [],
  };
  if (!report) {
    config.errors.push('Playwright did not produce a JSON report.');
    return config;
  }

  const rootDir = report.config?.rootDir;
  if (typeof rootDir === 'string' && rootDir.length > 0) {
    config.rootDir = path.resolve(base.cwd, rootDir);
  }

  const projectNames = new Set<string>();
  const testDirs = new Set<string>();
  for (const project of report.config?.projects ?? []) {
    if (project?.name) {
      projectNames.add(project.name);
    }
    if (typeof project?.testDir === 'string' && project.testDir.length > 0) {
      testDirs.add(path.resolve(config.cwd, project.testDir));
    }
  }
  config.testDirs = [...testDirs].sort();

  const files = new Map<string, DiscoveredFile>();

  for (const suite of report.suites ?? []) {
    collectSuite(suite, config, files, projectNames, [], true);
  }

  // Dynamic tests (e.g. generated in loops inside test.describe.configure or
  // non-standard helpers) may surface only as specs without a file suite.
  config.projects = [...projectNames].sort();
  config.files = [...files.values()].sort((a, b) => a.relativeFile.localeCompare(b.relativeFile));
  for (const error of report.errors ?? []) {
    if (error?.message) {
      config.errors.push(error.message);
      const location = error.location
        ? normalizeLocation(error.location, config)
        : parseErrorLocation(error.message, config);
      config.structuredErrors?.push({
        message: error.message,
        location,
      });
    }
  }
  return config;
}

function collectSuite(
  suite: JsonSuite,
  config: DiscoveredConfig,
  files: Map<string, DiscoveredFile>,
  projectNames: Set<string>,
  titlePath: string[],
  rootLevel: boolean,
): void {
  if (!suite || typeof suite !== 'object') {
    return;
  }
  const file = normalizeFile(suite.file, config);
  const title = typeof suite.title === 'string' ? suite.title : '';
  const fileEntry = file ? ensureFile(config, files, file) : undefined;

  const isFileSuite = rootLevel
    && titlePath.length === 0
    && file !== undefined
    && isRootFileSuiteTitle(title, file, config.rootDir);
  const suitePath = isFileSuite ? titlePath : title ? [...titlePath, title] : titlePath;

  let node: DiscoveredSuite | undefined;
  if (!isFileSuite && fileEntry && title) {
    node = {
      id: suiteId(config, file!, suitePath, suite.line),
      title,
      location: {
        file: file!,
        line: suite.line ?? 0,
        column: suite.column ?? 0,
      },
      suites: [],
      tests: [],
    };
    fileEntry.suites.push(node);
  }

  for (const spec of suite.specs ?? []) {
    const test = convertSpec(spec, config, suitePath, projectNames);
    if (!test) {
      continue;
    }
    if (node) {
      node.tests.push(test);
    } else if (fileEntry) {
      fileEntry.tests.push(test);
    }
  }

  for (const child of suite.suites ?? []) {
    const before = fileEntry?.suites.length ?? 0;
    collectSuite(child, config, files, projectNames, suitePath, false);
    // Nest child suites that were appended as top-level entries of the file.
    if (node && fileEntry && fileEntry.suites.length > before) {
      const nested = fileEntry.suites.splice(before);
      node.suites.push(...nested);
    }
  }
}

function convertSpec(
  spec: JsonSpec,
  config: DiscoveredConfig,
  titlePath: string[],
  projectNames: Set<string>,
): DiscoveredTest | undefined {
  if (!spec || typeof spec.title !== 'string') {
    return undefined;
  }
  const file = normalizeFile(spec.file, config);
  if (!file) {
    return undefined;
  }
  const projects = new Set<string>();
  // --list reports status=skipped even for runnable tests without results.
  const rows = spec.tests ?? [];
  const skipped = rows.length > 0 && rows.every((row) => row?.expectedStatus === 'skipped');
  for (const t of rows) {
    if (t?.projectName) {
      projects.add(t.projectName);
      projectNames.add(t.projectName);
    }
  }
  // JSON reporters can strip the leading @ from both suite and test tags.
  const tags = new Set<string>();
  for (const tag of Array.isArray(spec.tags) ? spec.tags : []) {
    const name = typeof tag === 'string' ? tag.trim().replace(/^@+/, '') : '';
    if (name) { tags.add(`@${name}`); }
  }
  const specId = typeof spec.id === 'string' && spec.id.length > 0 ? spec.id : fallbackSpecId(file, spec, titlePath);
  return {
    id: `${config.id}:${specId}`,
    title: spec.title,
    fullTitle: [...titlePath, spec.title].join(' '),
    location: {
      file,
      line: spec.line ?? 0,
      column: spec.column ?? 0,
    },
    projects: [...projects].sort(),
    tags: [...tags],
    skipped,
  };
}

function ensureFile(config: DiscoveredConfig, files: Map<string, DiscoveredFile>, file: string): DiscoveredFile {
  let entry = files.get(file);
  if (!entry) {
    entry = {
      id: `${config.id}:file:${path.relative(config.rootDir, file) || path.basename(file)}`,
      file,
      relativeFile: path.relative(config.rootDir, file) || path.basename(file),
      suites: [],
      tests: [],
    };
    files.set(file, entry);
  }
  return entry;
}

function suiteId(config: DiscoveredConfig, file: string, titlePath: string[], line?: number): string {
  return `${config.id}:suite:${path.relative(config.rootDir, file)}:${titlePath.join('>')}:${line ?? 0}`;
}

function fallbackSpecId(file: string, spec: JsonSpec, titlePath: string[]): string {
  return `spec:${file}:${spec.line ?? 0}:${[...titlePath, spec.title].join('>')}`;
}

function normalizeFile(file: string | undefined, config: DiscoveredConfig): string | undefined {
  if (typeof file !== 'string' || file.length === 0) {
    return undefined;
  }
  return path.resolve(config.rootDir, file);
}

function isRootFileSuiteTitle(title: string, file: string, rootDir: string): boolean {
  const normalizedTitle = portablePath(title);
  const relativeFile = portablePath(path.relative(rootDir, file));
  // Current Playwright reporters title a root file suite with its path relative
  // to rootDir. Keep the basename fallback for older/minimal JSON reporters.
  return normalizedTitle === relativeFile || normalizedTitle === portablePath(path.basename(file));
}

function portablePath(value: string): string {
  return path.posix.normalize(value.replaceAll('\\', '/'));
}

function parseReport(text: string): JsonReport | undefined {
  try {
    const report = JSON.parse(text) as JsonReport;
    return Array.isArray(report?.suites) || Array.isArray(report?.errors)
      || typeof report?.config?.rootDir === 'string' || Array.isArray(report?.config?.projects)
      ? report : undefined;
  } catch {
    return undefined;
  }
}

/** Scan noisy stdout once, skipping unrelated objects and braces inside strings. */
export function extractJson(stdout: string): JsonReport | undefined {
  if (typeof stdout !== 'string') { return undefined; }
  const direct = parseReport(stdout);
  if (direct) { return direct; }
  const start = /\{\s*"/g;
  let match;
  while ((match = start.exec(stdout))) {
    let depth = 1;
    let quoted = false;
    for (let i = match.index + 1; i < stdout.length; i++) {
      const char = stdout[i];
      if (quoted && char === '\\') { i++; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (quoted) { continue; }
      if (char === '{') { depth++; }
      if (char === '}') { depth--; }
      if (depth === 0) {
        const report = parseReport(stdout.slice(match.index, i + 1));
        if (report) { return report; }
        start.lastIndex = i + 1;
        break;
      }
    }
    if (depth) { break; }
  }
  return undefined;
}

function normalizeLocation(
  loc: { file: string; line: number; column: number },
  config: DiscoveredConfig,
): DiscoveredLocation | undefined {
  const file = normalizeFile(loc.file, config);
  if (!file) {
    return undefined;
  }
  return {
    file,
    line: Math.max(1, loc.line || 1),
    column: Math.max(1, loc.column || 1),
  };
}

export function parseErrorLocation(
  message: string,
  config: { rootDir: string },
): DiscoveredLocation | undefined {
  // Keep the drive colon in the path. Playwright reports either file: message (line:column)
  // or file:line:column, and folder names may contain spaces or parentheses.
  const match = message.match(/\b(?:SyntaxError|Error):[ \t]*((?:[A-Za-z]:[\\/])?[^:\r\n]+):[^\r\n]*?\((\d+):(\d+)\)/)
    ?? message.match(/\b(?:SyntaxError|Error):[ \t]*((?:[A-Za-z]:[\\/])?[^:\r\n]+):(\d+):(\d+)/);
  if (!match) { return undefined; }
  return {
    file: path.resolve(config.rootDir, match[1]),
    line: parseInt(match[2], 10),
    column: parseInt(match[3], 10),
  };
}

const ANSI_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

export function stripBabelFrame(text: string): string {
  const result: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().match(/>?\s*\d*\s*\|/)) {
      result.push(line);
    }
  }
  return result.join('\n').trim();
}


