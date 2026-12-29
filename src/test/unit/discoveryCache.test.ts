import * as assert from 'assert';
import { DiscoveryCache } from '../../core/discoveryCache';

suite('discovery cache', () => {
  const model = { id: 'a', cwd: '/ws', rootDir: '/ws', projects: ['browserless'], files: [], errors: [] };
  const file = '/ws/test.spec.ts';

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
