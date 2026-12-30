import * as assert from 'assert';
import * as path from 'path';
import { SourceTestIdentity, SourceTestIndex } from '../../core/testIdentity';

suite('source test index', () => {
  const cwd = path.resolve('workspace');
  const file = 'tests/generated.spec.ts';
  const declaration = { file, line: 10, column: 3 };
  const item = (name: string) => ({ ...declaration, title: `suite › ${name}`, titlePath: ['suite', name] });

  test('matches rooted, relative and fully qualified aliases without crossing workspace drives', () => {
    // On Windows the run may be on a different drive from the extension host.
    const root = path.sep === '\\' ? 'R:\\' : '/';
    const workspace = path.join(root, 'workspace');
    const index = new SourceTestIndex<SourceTestIdentity>((test) => test, workspace);
    const source = { ...item('alias'), file: '/workspace/tests/generated.spec.ts' };
    index.add(source);
    assert.strictEqual(index.find(item('alias')), source);
    assert.strictEqual(index.find({ ...source, file: path.join(workspace, file) }), source);
    assert.deepStrictEqual(index.atLocation({ ...source, file: './tests/generated.spec.ts' }), [source]);
    const other = path.sep === '\\' ? 'S:\\workspace' : '/other/workspace';
    assert.strictEqual(index.find({ ...source, file: path.join(other, file) }), undefined);
  });

  for (const count of [4, 2000]) {
    test(`keeps structured titles and unambiguous legacy fallbacks with ${count} cases per line`, () => {
      const entries: SourceTestIdentity[] = Array.from({ length: count }, (_, i) => item(`case ${i}`));
      const index = new SourceTestIndex<number>((row) => entries[row], cwd);
      entries.forEach((_, row) => index.add(row));
      const first = { ...entries[0], file: path.resolve(cwd, file), title: undefined };
      assert.strictEqual(index.find(first), 0);
      assert.strictEqual(index.find({ ...first, column: undefined }), 0);
      assert.strictEqual(index.find({ ...first, column: 1 }), undefined);
      assert.strictEqual(index.find({ ...first, line: 11 }), undefined);
      assert.strictEqual(index.find({ ...first, file: 'other.spec.ts' }), undefined);
      const legacy = { ...declaration, title: 'generated.spec.ts › suite › case 0 @fast (retry #1)' };
      // Add new rows after both exact and legacy lookups have warmed.
      index.add(entries.push(legacy) - 1);
      assert.strictEqual(index.find(first), 0, 'exact structured match wins');
      assert.strictEqual(index.find(legacy), count, 'exact legacy match wins');
      assert.strictEqual(index.find({ ...first, column: undefined }), undefined, 'ambiguous fallback');
      index.add(entries.push({ ...item('new'), column: undefined }) - 1);
      assert.strictEqual(index.find(item('new')), count + 1);
      assert.deepStrictEqual(index.atLocation({ ...legacy, column: 2 }), [count + 1]);
      assert.strictEqual(index.atLocation(legacy).length, count + 2);
      index.add(entries.push(item('case 0')) - 1);
      assert.strictEqual(index.find(first), undefined, 'duplicate exact match');
    });
  }

  test('preserves title segments as a source line grows into a large generated declaration', () => {
    const index = new SourceTestIndex<SourceTestIdentity>((test) => test, cwd);
    const nested = { ...item('one'), titlePath: ['suite', 'nested', 'one'] };
    const literal = item('nested\x1fone');
    const empty = { ...item(''), titlePath: [] };
    const blank = { ...item(''), titlePath: [''] };
    index.add(empty);
    index.add(blank);
    assert.strictEqual(index.find(empty), empty);
    assert.strictEqual(index.find(blank), blank);
    index.add(nested);
    index.add(literal);
    assert.strictEqual(index.find(literal), literal);
    for (let i = 0; i < 100; i++) {
      const test = item(`case ${i}`);
      index.add(test);
      assert.strictEqual(index.find(test), test);
    }
    assert.strictEqual(index.find(empty), empty);
    assert.strictEqual(index.find(blank), blank);
    assert.strictEqual(index.find(nested), nested);
    assert.strictEqual(index.find(literal), literal);
  });
});
