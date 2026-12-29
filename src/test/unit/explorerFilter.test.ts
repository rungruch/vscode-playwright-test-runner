import * as assert from 'assert';
import { parseDiscoveryOutput } from '../../core/discoveryParser';
import { ExplorerFilter } from '../../core/explorerFilter';
import { explorerTree, ExplorerNode } from '../../core/explorerTree';

suite('explorer search', () => {
  const file = '/workspace/tests/login.spec.ts';
  const spec = (title: string, tags: string[], line: number) => ({ id: title, title, tags, file, line,
    tests: [{ projectName: 'chromium' }] });
  const nodes = explorerTree(parseDiscoveryOutput(JSON.stringify({ suites: [{ title: 'tests/login.spec.ts', file,
    suites: [{ title: 'Account settings', file, line: 1,
      specs: [spec('logs in', ['@smoke'], 3), spec('logs out', ['@smoke-long', '@slow'], 6)],
      suites: [{ title: 'nested', file, line: 8, specs: [spec('updates profile', ['@smoke', '@slow'], 10)] }],
    }],
  }] }), { id: 'config', cwd: '/workspace' }), 1, (file) => `file://${file}`);
  const filter = new ExplorerFilter();
  const project = (query: string) => filter.project(nodes, query, '/workspace');
  const flatten = (nodes: ExplorerNode[]): ExplorerNode[] => nodes.flatMap((node) => [node, ...flatten(node.children)]);
  const matches = (query: string) => flatten(project(query).nodes).filter((node) => node.kind === 'test').map((node) => node.label);

  test('combines case-insensitive text, suite phrases, relative paths, exclusions, and complete tags', () => {
    assert.deepStrictEqual(matches('"ACCOUNT SETTINGS" tests/login @SMOKE !@slow !out'), ['logs in']);
    assert.deepStrictEqual(matches('nested profile @smoke @slow'), ['updates profile']);
    assert.deepStrictEqual(matches('@smoke'), ['logs in', 'updates profile']);
    assert.deepStrictEqual(matches('!"logs in" !@slow'), []);
    assert.deepStrictEqual(matches('logs !out'), ['logs in']);
  });

  test('retains ancestors and logical IDs/selections without mutating the inventory', () => {
    const retained = flatten(project('profile').nodes);
    assert.deepStrictEqual(retained.map((node) => node.kind), ['folder', 'file', 'suite', 'suite', 'test']);
    const original = flatten(nodes);
    for (const node of retained) {
      const source = original.find((entry) => entry.id === node.id)!;
      if (node.kind !== 'folder' && source.kind !== 'folder') { assert.strictEqual(node.selection, source.selection); }
    }
    assert.strictEqual(flatten(nodes).filter((node) => node.kind === 'test').length, 3);
    assert.deepStrictEqual(matches('no such test'), []);
    assert.strictEqual(project('no such test').total, 3);
    assert.strictEqual(project('no such test').matching, 0);
    assert.strictEqual(project('').nodes, nodes);
  });

  test('caches by query and inventory snapshot across result updates', () => {
    assert.strictEqual(project('profile'), project('profile'));
    assert.notStrictEqual(project('profile'), filter.project([...nodes], 'profile', '/workspace'));
    assert.notStrictEqual(project('profile'), project('logs'));
  });

  test('recomputes indexed relative paths for a different workspace and survives cache eviction', () => {
    const index = new ExplorerFilter();
    const original = index.project(nodes, 'tests/login', '/workspace');
    assert.strictEqual(original.matching, 3);
    assert.strictEqual(index.project(nodes, 'tests/login', '/workspace/tests').matching, 0);
    for (let i = 0; i < 25; i++) { index.project(nodes, `query-${i}`, '/workspace'); }
    assert.deepStrictEqual(index.project(nodes, 'tests/login', '/workspace'), original);
    assert.strictEqual(index.project(nodes, '  ', '/workspace').nodes, nodes);
  });

  test('supports legacy title tags and file paths for tests without an executable location', () => {
    const file = '/workspace/tests/legacy.spec.ts';
    const legacy = explorerTree(parseDiscoveryOutput(JSON.stringify({ suites: [{ title: 'tests/legacy.spec.ts', file,
      suites: [{ title: 'Parent @suite', file, line: 1, specs: [
        { title: 'legacy @old', file, line: 0, tests: [{ projectName: 'default' }] },
        { title: 'legacy @old-long', file, line: 2, tests: [{ projectName: 'default' }] },
      ] }],
    }] }), { id: 'legacy', cwd: '/workspace' }), 1, (file) => `file://${file}`);
    assert.strictEqual(filter.project(legacy, '@old @suite !@old-long tests/legacy', '/workspace').matching, 1);
    assert.strictEqual(filter.project(legacy, '@old-long', '/workspace').matching, 1);
  });
});
