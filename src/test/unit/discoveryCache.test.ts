import * as assert from 'assert';
import * as path from 'path';
import { DiscoveryCache, modelContainsFile, patchInventory, scopeInventory } from '../../core/discoveryCache';

suite('discovery cache', () => {
  const model = { id: 'a', cwd: '/ws', rootDir: '/ws', projects: ['browserless'], files: [], errors: [] };
  const file = '/ws/test.spec.ts';
  const entries = ['a.spec.ts', 'b.spec.ts'].map(relativeFile => ({
    id: relativeFile, file: path.resolve('/ws', relativeFile), relativeFile, suites: [], tests: [],
  }));
  const inventory = { ...model, files: entries };
  const [first, second] = entries;

  test('evicts only the changed file and stale full report while an inventory patch is pending', () => {
    const cache = new DiscoveryCache();
    cache.store('a', undefined, inventory);
    cache.versions.set('a', '1.62.1');
    for (const { file } of entries) {
      cache.store('a', file, scopeInventory(inventory, file));
      cache.record('a', file, { targetId: 'a', cwd: model.cwd, scopeFile: file, projects: model.projects,
        durationMs: 1, startedAt: 1, commandPreview: 'list' });
    }
    const other = cache.model('a', second.file);
    cache.invalidateFile('a', first.file);
    assert.strictEqual(cache.model('a'), undefined);
    assert.strictEqual(cache.model('a', first.file), undefined);
    assert.strictEqual(cache.diagnosticsFor('a', first.file), undefined);
    assert.strictEqual(cache.model('a', second.file), other);
    assert.ok(cache.diagnosticsFor('a', second.file));
    assert.strictEqual(cache.versions.get('a'), '1.62.1');
    assert.deepStrictEqual(cache.projectMetadata.get('a'), model.projects);
  });

  test('patches and removes a known file without mutating the original inventory or its index', () => {
    const replacement = { ...first };
    const updated = patchInventory(inventory, first.file, { ...model, files: [replacement] });
    assert.ok(updated);
    assert.strictEqual(updated.files[0], replacement);
    assert.strictEqual(updated.files[1], second);
    assert.strictEqual(scopeInventory(updated, first.file).files[0], replacement);
    const removed = patchInventory(updated, first.file, model);
    assert.ok(removed);
    assert.deepStrictEqual(removed.files, [second]);
    assert.deepStrictEqual(scopeInventory(removed, first.file).files, []);
    assert.strictEqual(modelContainsFile(inventory, first.file), true);
    assert.strictEqual(inventory.files[0], first);
  });

  test('rejects helper, partial, cross-file and config-changing reports as inventory patches', () => {
    assert.strictEqual(patchInventory(inventory, path.resolve('/ws/helper.ts'), model), undefined);
    assert.strictEqual(patchInventory({ ...inventory, errors: ['broken'] }, first.file, model), undefined);
    for (const report of [inventory, { ...model, errors: ['broken'] }, { ...model, projects: ['other'] },
      { ...model, rootDir: '/another' }, { ...model, testDirs: ['/other'] }]) {
      assert.strictEqual(patchInventory(inventory, first.file, report), undefined);
    }
  });

  test('keeps full and scoped failures independent and allows scoped recovery', () => {
    const cache = new DiscoveryCache();
    cache.recordError('a', file, 'file failed');
    assert.strictEqual(cache.hasFailure('a'), false);
    assert.strictEqual(cache.errorFor('a', file), 'file failed');
    cache.store('a', file, model);
    assert.strictEqual(cache.errorFor('a', file), undefined);
    cache.recordError('a', undefined, 'inventory failed');
    assert.ok(cache.hasFailure('a'));
    assert.strictEqual(cache.hasFailure('a', file), false);
    assert.strictEqual(cache.model('a', file), model);
    assert.strictEqual(cache.model('a'), undefined);
  });

  test('invalidates only the target and retains CLI metadata until a config change', () => {
    const cache = new DiscoveryCache();
    cache.store('a', undefined, model);
    cache.store('a', file, model);
    cache.store('ab', file, { ...model, id: 'ab' });
    cache.versions.set('a', '1.62.1');
    cache.invalidate('a', false);
    assert.strictEqual(cache.model('a'), undefined);
    assert.strictEqual(cache.model('a', file), undefined);
    assert.strictEqual(cache.model('ab', file)?.id, 'ab');
    assert.strictEqual(cache.versions.get('a'), '1.62.1');
    assert.deepStrictEqual(cache.projectMetadata.get('a'), model.projects);
    cache.invalidate('a', true);
    assert.strictEqual(cache.versions.get('a'), undefined);
    assert.strictEqual(cache.projectMetadata.get('a'), undefined);
    assert.deepStrictEqual([...new Set(cache.targetIds())], ['ab']);
  });
});
