import * as assert from 'assert';
import { supportsSnapshotUpdateModes } from '../../core/version';

suite('snapshot mode compatibility', () => {
  test('requires a known CLI version with explicit snapshot modes', () => {
    assert.strictEqual(supportsSnapshotUpdateModes('Version 1.38.0'), false);
    assert.strictEqual(supportsSnapshotUpdateModes('Version 1.49.2'), false);
    assert.strictEqual(supportsSnapshotUpdateModes('Version 1.50.0'), true);
    assert.strictEqual(supportsSnapshotUpdateModes('Version 1.62.1'), true);
    assert.strictEqual(supportsSnapshotUpdateModes(''), false);
  });
});
