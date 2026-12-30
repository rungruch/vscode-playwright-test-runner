import * as path from 'path';
import { parse } from '@babel/parser';
import {
  DiscoveredConfig,
  DiscoveredFile,
  DiscoveredSuite,
  DiscoveredTest,
} from './model';

interface CalleeInfo {
  kind: 'test' | 'suite';
  skipped: boolean;
}

/**
 * Fast in-memory AST parser for Playwright test files using `@babel/parser`.
 * Extracts test and suite locations without spawning child processes.
 */
export function parseTestFileAst(
  code: string,
  filePath: string,
  options?: { targetId?: string; rootDir?: string; allowUnboundTests?: boolean },
): DiscoveredConfig {
  const sourceRoot = options?.rootDir ? path.resolve(options.rootDir) : undefined;
  const normalizedFile = path.resolve(sourceRoot ?? '.', filePath);
  const targetId = options?.targetId ?? 'ast';
  const rootDir = sourceRoot ?? path.dirname(normalizedFile);
  const relativeFile = path.relative(rootDir, normalizedFile) || path.basename(normalizedFile);

  const fileEntry: DiscoveredFile = {
    id: `${targetId}:file:${relativeFile}`,
    file: normalizedFile,
    relativeFile,
    suites: [],
    tests: [],
  };

  const config: DiscoveredConfig = {
    id: targetId,
    cwd: rootDir,
    rootDir,
    projects: [],
    files: [fileEntry],
    errors: [],
  };

  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(code, {
      sourceType: 'unambiguous',
      plugins: [
        'typescript',
        'jsx',
        'decorators',
      ],
      errorRecovery: true,
    });
  } catch (err) {
    config.errors.push(err instanceof Error ? err.message : String(err));
    if (options?.allowUnboundTests !== false) {
      scanFallback(code, fileEntry, targetId, normalizedFile);
    } else {
      config.files = [];
    }
    return config;
  }

  const bindings = testBindings(ast, options?.allowUnboundTests !== false);

  // Active stack of suites: top is currently enclosing suite (null means root)
  const suiteStack: DiscoveredSuite[] = [];

  // Recursive AST walker
  function walk(node: unknown): void {
    if (!node || typeof node !== 'object') {
      return;
    }

    if (isCallExpression(node)) {
      const calleeInfo = resolveCallee(node.callee, bindings);
      const callback = node.arguments.at(-1) as { type?: string } | undefined;
      if (calleeInfo && node.arguments.length >= 2 && callback
        && ['ArrowFunctionExpression', 'FunctionExpression', 'Identifier'].includes(callback.type ?? '')) {
        const title = extractTitle(node.arguments[0]);
        const tags = extractTags(node.arguments);
        const line = node.loc?.start.line ?? 1;
        const column = (node.loc?.start.column ?? 0) + 1;

        if (calleeInfo.kind === 'suite') {
          const currentSuite = suiteStack[suiteStack.length - 1];
          const suitePath = currentSuite ? [...suiteTitlePath(suiteStack), title] : [title];
          const suite: DiscoveredSuite = {
            id: `${targetId}:suite:${relativeFile}:${suitePath.join('>')}:${line}`,
            title,
            location: { file: normalizedFile, line, column },
            suites: [],
            tests: [],
          };

          if (currentSuite) {
            currentSuite.suites.push(suite);
          } else {
            fileEntry.suites.push(suite);
          }

          suiteStack.push(suite);

          // Traverse arguments (including the suite callback) with this suite active
          for (const arg of node.arguments) {
            walk(arg);
          }

          suiteStack.pop();
          return;
        } else if (calleeInfo.kind === 'test') {
          const currentSuite = suiteStack[suiteStack.length - 1];
          const titlePath = currentSuite ? [...suiteTitlePath(suiteStack), title] : [title];
          const test: DiscoveredTest = {
            id: `${targetId}:spec:${normalizedFile}:${line}:${titlePath.join('>')}`,
            title,
            fullTitle: titlePath.join(' '),
            location: { file: normalizedFile, line, column },
            projects: [],
            tags,
            skipped: calleeInfo.skipped,
          };

          if (currentSuite) {
            currentSuite.tests.push(test);
          } else {
            fileEntry.tests.push(test);
          }

          // Runtime annotations and helper calls inside test bodies are not declarations.
          return;
        }
      }
    }

    // Generic traversal for object properties, array items, child statements
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'comments' || key === 'tokens') {
        continue;
      }
      const child = (node as Record<string, unknown>)[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          walk(item);
        }
      } else if (child && typeof child === 'object') {
        walk(child);
      }
    }
  }

  walk(ast);
  if (bindings.size === 0) {
    config.files = [];
  }
  return config;
}

type TestBinding = 'test' | 'describe' | 'namespace';

/** Follow imported Playwright/fixture aliases and locally extended test objects. */
function testBindings(ast: ReturnType<typeof parse>, allowUnbound: boolean): Map<string, TestBinding> {
  const bindings = new Map<string, TestBinding>(allowUnbound ? [['test', 'test'], ['it', 'test'], ['describe', 'describe']] : []);
  const unbound = new Set(bindings.keys());
  const mergers = new Set<string>();
  for (const statement of ast.program.body) {
    if (statement.type !== 'ImportDeclaration') { continue; }
    const source = statement.source.value;
    const playwright = source === '@playwright/test' || source.startsWith('@playwright/experimental-ct-');
    const fixture = source.startsWith('./') || source.startsWith('../');
    for (const specifier of statement.specifiers) {
      bindings.delete(specifier.local.name);
      unbound.delete(specifier.local.name);
      if (statement.importKind === 'type') { continue; }
      if (specifier.type === 'ImportNamespaceSpecifier' && (playwright || fixture)) {
        bindings.set(specifier.local.name, 'namespace');
      }
      if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') { continue; }
      const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
      if (!playwright && !fixture && ['test', 'it', 'describe'].includes(imported)) {
        for (const name of unbound) { bindings.delete(name); }
        unbound.clear();
      }
      if ((playwright || fixture) && imported === 'test') { bindings.set(specifier.local.name, 'test'); }
      if (playwright && imported === 'mergeTests') { mergers.add(specifier.local.name); }
    }
  }
  function collect(node: unknown): void {
    if (!node || typeof node !== 'object') { return; }
    const n = node as { type?: string; id?: { type?: string; name?: string; properties?: Array<{ key?: { name?: string }; value?: { name?: string } }> }; init?: { type?: string; callee?: unknown; arguments?: Array<{ type?: string; value?: string }> } };
    if (['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ClassDeclaration'].includes(n.type ?? '')) { return; }
    if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && n.id.name) {
      const parts = flattenCallee(n.init?.callee);
      const source = n.init?.arguments?.[0]?.value;
      const extended = parts.at(-1) === 'extend' && bindings.get(parts[0]) === 'test';
      const merged = parts.length === 1 && mergers.has(parts[0]);
      if (extended || merged) { bindings.set(n.id.name, 'test'); }
      else if (parts[0] === 'require' && source === '@playwright/test') { bindings.set(n.id.name, 'namespace'); }
      else { bindings.delete(n.id.name); }
    }
    if (n.type === 'VariableDeclarator' && n.id?.type === 'ObjectPattern') {
      const parts = flattenCallee(n.init?.callee);
      const source = n.init?.arguments?.[0]?.value;
      for (const property of n.id.properties ?? []) {
        if (!property.value?.name) { continue; }
        bindings.delete(property.value.name);
        if (parts[0] === 'require' && source && (source === '@playwright/test' || source.startsWith('.'))
          && property.key?.name === 'test') { bindings.set(property.value.name, 'test'); }
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'loc' || key === 'comments' || key === 'tokens') { continue; }
      if (Array.isArray(child)) { child.forEach(collect); }
      else if (child && typeof child === 'object') { collect(child); }
    }
  }
  collect(ast);
  return bindings;
}

function suiteTitlePath(stack: readonly DiscoveredSuite[]): string[] {
  return stack.map((s) => s.title);
}

function isCallExpression(node: unknown): node is {
  type: 'CallExpression';
  callee: unknown;
  arguments: unknown[];
  loc?: { start: { line: number; column: number } };
} {
  return typeof node === 'object' && node !== null && (node as { type?: string }).type === 'CallExpression';
}

function resolveCallee(callee: unknown, bindings: Map<string, TestBinding>): CalleeInfo | undefined {
  if (!callee || typeof callee !== 'object') {
    return undefined;
  }

  let parts = flattenCallee(callee);
  if (parts.length === 0) {
    return undefined;
  }

  const binding = bindings.get(parts[0]);
  if (!binding) {
    return undefined;
  }
  if (binding === 'namespace') {
    if (parts[1] !== 'test') { return undefined; }
    parts = ['test', ...parts.slice(2)];
  } else {
    parts = [binding, ...parts.slice(1)];
  }
  const root = parts[0];

  // Exclude non-test Playwright APIs
  const second = parts[1];
  if (
    second === 'step' ||
    second === 'beforeEach' ||
    second === 'afterEach' ||
    second === 'beforeAll' ||
    second === 'afterAll' ||
    second === 'use' ||
    second === 'expect' ||
    second === 'info' ||
    second === 'setTimeout' ||
    second === 'slow' && parts.length === 2 && root === 'test'
  ) {
    return undefined;
  }

  // Suites: describe(...), test.describe(...)
  if (root === 'describe' || (root === 'test' && second === 'describe')) {
    if (parts.includes('configure')) {
      return undefined;
    }
    const isSkipped = parts.includes('skip') || parts.includes('fixme');
    return { kind: 'suite', skipped: isSkipped };
  }

  // Tests: test(...), it(...), test.only(...), test.skip(...), etc.
  if ((root === 'test' || root === 'it') && parts.slice(1).every((part) => ['only', 'skip', 'fixme', 'fail'].includes(part))) {
    const isSkipped = parts.includes('skip') || parts.includes('fixme');
    return { kind: 'test', skipped: isSkipped };
  }

  return undefined;
}

function flattenCallee(node: unknown): string[] {
  if (!node || typeof node !== 'object') {
    return [];
  }
  const n = node as { type?: string; name?: string; object?: unknown; property?: { name?: string; value?: string } };
  if (n.type === 'Identifier' && typeof n.name === 'string') {
    return [n.name];
  }
  if (n.type === 'MemberExpression' && n.object && n.property) {
    const parent = flattenCallee(n.object);
    const prop = typeof n.property.name === 'string' ? n.property.name : String(n.property.value ?? '');
    return [...parent, prop];
  }
  return [];
}

function extractTitle(arg: unknown): string {
  if (!arg || typeof arg !== 'object') {
    return '<unnamed>';
  }
  const a = arg as { type?: string; value?: unknown; quasis?: Array<{ value?: { raw?: string } }> };
  if (a.type === 'StringLiteral' && typeof a.value === 'string') {
    return a.value;
  }
  if (a.type === 'TemplateLiteral' && Array.isArray(a.quasis)) {
    return a.quasis.map((q) => q.value?.raw ?? '').join('${...}');
  }
  if (a.type === 'BinaryExpression') {
    const bin = arg as { left: unknown; right: unknown };
    return `${extractTitle(bin.left)} ${extractTitle(bin.right)}`.trim();
  }
  return '<unnamed>';
}

function extractTags(args: unknown[]): string[] {
  const tags = new Set<string>();

  // 1. Tags in title string
  const title = extractTitle(args[0]);
  const matched = title.match(/@[A-Za-z0-9_./:-]+/g);
  if (matched) {
    for (const t of matched) {
      tags.add(t);
    }
  }

  // 2. Options object in args[1], e.g. { tag: '@smoke' } or { tag: ['@smoke', '@fast'] }
  if (args.length > 1 && typeof args[1] === 'object' && args[1] !== null) {
    const opt = args[1] as { type?: string; properties?: unknown[] };
    if (opt.type === 'ObjectExpression' && Array.isArray(opt.properties)) {
      for (const prop of opt.properties) {
        if (typeof prop === 'object' && prop !== null) {
          const p = prop as {
            key?: { name?: string; value?: string };
            value?: { type?: string; value?: string; elements?: unknown[] };
          };
          const key = p.key?.name ?? p.key?.value;
          if (key === 'tag' && p.value) {
            if (p.value.type === 'StringLiteral' && typeof p.value.value === 'string') {
              tags.add(p.value.value);
            } else if (p.value.type === 'ArrayExpression' && Array.isArray(p.value.elements)) {
              for (const el of p.value.elements) {
                if (el && typeof el === 'object' && (el as { type?: string }).type === 'StringLiteral') {
                  const val = (el as { value?: string }).value;
                  if (typeof val === 'string') {
                    tags.add(val);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  return [...tags].sort((a, b) => a.localeCompare(b));
}

/**
 * Resilient regex fallback scanner used only when the file contains syntax errors
 * that prevent AST generation (e.g. unclosed string literal while typing).
 */
function scanFallback(
  code: string,
  fileEntry: DiscoveredFile,
  targetId: string,
  normalizedFile: string,
): void {
  const lines = code.split(/\r?\n/);
  const suiteRegex = /^\s*(?:test\.describe|describe)(?:\.(?:only|skip|serial|parallel))?\s*\(\s*(['"`])(.*?)\1/g;
  const testRegex = /^\s*(?:test|it)(?:\.(?:only|skip|fixme|fail))?\s*\(\s*(['"`])(.*?)\1/g;

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    const lineNumber = i + 1;

    let match: RegExpExecArray | null;
    suiteRegex.lastIndex = 0;
    while ((match = suiteRegex.exec(lineText)) !== null) {
      const title = match[2];
      fileEntry.suites.push({
        id: `${targetId}:suite:${fileEntry.relativeFile}:${title}:${lineNumber}`,
        title,
        location: { file: normalizedFile, line: lineNumber, column: match.index + match[0].search(/\S/) + 1 },
        suites: [],
        tests: [],
      });
    }

    testRegex.lastIndex = 0;
    while ((match = testRegex.exec(lineText)) !== null) {
      const title = match[2];
      const tags = (title.match(/@[A-Za-z0-9_./:-]+/g) ?? []).sort((a, b) => a.localeCompare(b));
      const skipped = match[0].includes('.skip') || match[0].includes('.fixme');
      fileEntry.tests.push({
        id: `${targetId}:spec:${normalizedFile}:${lineNumber}:${title}`,
        title,
        fullTitle: title,
        location: { file: normalizedFile, line: lineNumber, column: match.index + match[0].search(/\S/) + 1 },
        projects: [],
        tags,
        skipped,
      });
    }
  }
}
