import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectPackageManager, findLocalPlaywrightCli, findPackageRoot, findPnpFiles, hasPlaywrightTest } from '../../core/packageManager';
import { environmentForCli, packageManagerCommand, resolveCli } from '../../core/cliResolution';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pw-pm-test-'));
}

suite('packageManager', () => {
  let root: string;

  setup(() => {
    root = makeTempDir();
  });

  teardown(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('detects pnpm from pnpm-lock.yaml', () => {
    fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), '');
    assert.strictEqual(detectPackageManager(root), 'pnpm');
  });

  test('detects yarn from yarn.lock', () => {
    fs.writeFileSync(path.join(root, 'yarn.lock'), '');
    assert.strictEqual(detectPackageManager(root), 'yarn');
  });

  test('detects bun from bun.lockb', () => {
    fs.writeFileSync(path.join(root, 'bun.lockb'), '');
    assert.strictEqual(detectPackageManager(root), 'bun');
  });

  test('defaults to npm with no lockfile', () => {
    assert.strictEqual(detectPackageManager(root), 'npm');
  });

  test('walks up from a subdirectory to find the lockfile', () => {
    fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), '');
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    assert.strictEqual(detectPackageManager(sub, root), 'pnpm');
  });

  test('prefers the nearest lockfile when nested', () => {
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'yarn.lock'), '');
    assert.strictEqual(detectPackageManager(sub, root), 'yarn');
  });

  test('findPackageRoot finds the nearest package.json', () => {
    const sub = path.join(root, 'a', 'b');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    assert.strictEqual(findPackageRoot(sub, root), root);
    assert.strictEqual(findPackageRoot(root), root);
  });

  test('findLocalPlaywrightCli finds @playwright/test cli.js', () => {
    const cliDir = path.join(root, 'node_modules', '@playwright', 'test');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(path.join(cliDir, 'cli.js'), '');
    const found = findLocalPlaywrightCli(root);
    assert.strictEqual(found, path.join(cliDir, 'cli.js'));
  });

  test('recognizes declared configless Test dependencies before installation', () => {
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { '@playwright/test': '^1.38.0' } }));
    assert.ok(hasPlaywrightTest(sub));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { playwright: '^1.38.0' } }));
    assert.ok(hasPlaywrightTest(root));
  });

  test('recognizes hoisted local Test installations and excludes playwright-core alone', () => {
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    const core = path.join(root, 'node_modules', 'playwright-core');
    fs.mkdirSync(core, { recursive: true });
    fs.writeFileSync(path.join(core, 'cli.js'), '');
    assert.ok(!hasPlaywrightTest(sub));
    const test = path.join(root, 'node_modules', '@playwright', 'test');
    fs.mkdirSync(test, { recursive: true });
    fs.writeFileSync(path.join(test, 'cli.js'), '');
    assert.ok(hasPlaywrightTest(sub));
  });

  test('recognizes component testing packages in dependencies and local install', () => {
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { '@playwright/experimental-ct-react': '^1.38.0' } }));
    assert.ok(hasPlaywrightTest(sub));

    const ctDir = path.join(root, 'node_modules', '@playwright', 'experimental-ct-vue');
    fs.mkdirSync(ctDir, { recursive: true });
    fs.writeFileSync(path.join(ctDir, 'cli.js'), '');
    const found = findLocalPlaywrightCli(root);
    assert.strictEqual(found, path.join(ctDir, 'cli.js'));
  });

  test('findPnpFiles discovers .pnp.cjs and .pnp.loader.mjs in ancestor hierarchy', () => {
    const sub = path.join(root, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(root, '.pnp.cjs'), '');
    fs.writeFileSync(path.join(root, '.pnp.loader.mjs'), '');
    const found = findPnpFiles(sub);
    assert.ok(found);
    assert.strictEqual(found?.pnpCjs, path.join(root, '.pnp.cjs'));
    assert.strictEqual(found?.pnpLoader, path.join(root, '.pnp.loader.mjs'));
  });

  test('caches positive and negative PnP lookups until target replacement and respects the lookup boundary', () => {
    const cwd = path.join(root, 'app');
    fs.mkdirSync(cwd);
    const command = packageManagerCommand('yarn');
    const pnp = path.join(root, '.pnp.cjs');
    const options = { cwd, workspaceFolder: root };
    assert.strictEqual(environmentForCli(command, {}, options).NODE_OPTIONS, undefined);
    fs.writeFileSync(pnp, '');
    assert.strictEqual(environmentForCli(command, {}, options).NODE_OPTIONS, undefined);
    const refreshed = packageManagerCommand('yarn');
    assert.ok(environmentForCli(refreshed, {}, options).NODE_OPTIONS?.includes(pnp));
    fs.unlinkSync(pnp);
    assert.ok(environmentForCli(refreshed, {}, options).NODE_OPTIONS?.includes(pnp));
    assert.strictEqual(environmentForCli(refreshed, {}, { cwd, workspaceFolder: cwd }).NODE_OPTIONS, undefined);
    assert.strictEqual(environmentForCli(packageManagerCommand('yarn'), {}, options).NODE_OPTIONS, undefined);
  });

  test('does not identify unrelated or malformed packages as Test projects', () => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { jest: '*' } }));
    assert.ok(!hasPlaywrightTest(root));
    fs.writeFileSync(path.join(root, 'package.json'), '{broken');
    assert.ok(!hasPlaywrightTest(root));
  });
});

suite('cliResolution', () => {
  test('explicit executable wins over detection', () => {
    const cli = resolveCli({ executable: '/usr/local/bin/mypw', arguments: ['run'], cwd: '/nonexistent' });
    assert.deepStrictEqual(cli, {
      executable: '/usr/local/bin/mypw',
      argsPrefix: ['run'],
      source: 'explicit',
    });
  });

  test('falls back to the detected package manager', () => {
    const cli = resolveCli({ cwd: '/definitely/not/a/real/path-xyz-123' });
    assert.strictEqual(cli.source, 'package-manager');
    assert.ok(cli.argsPrefix.includes('playwright'));
  });

  test('package manager commands are structured (no shell strings)', () => {
    assert.deepStrictEqual(packageManagerCommand('npm').argsPrefix, ['--no-install', 'playwright']);
    assert.deepStrictEqual(packageManagerCommand('pnpm').argsPrefix, ['exec', 'playwright']);
    assert.deepStrictEqual(packageManagerCommand('yarn').argsPrefix, ['playwright']);
    assert.deepStrictEqual(packageManagerCommand('bun').argsPrefix,
      process.platform === 'win32' ? ['x', '--no-install', 'playwright'] : ['--no-install', 'playwright']);
  });

  test('windows executables use .cmd shims', () => {
    assert.deepStrictEqual(packageManagerCommand('bun', 'win32'), { executable: 'bun.exe',
      argsPrefix: ['x', '--no-install', 'playwright'], source: 'package-manager' });
    if (process.platform === 'win32') {
      assert.strictEqual(packageManagerCommand('npm').executable, 'npx.cmd');
      assert.strictEqual(packageManagerCommand('pnpm').executable, 'pnpm.cmd');
    } else {
      assert.strictEqual(packageManagerCommand('npm').executable, 'npx');
      assert.strictEqual(packageManagerCommand('pnpm').executable, 'pnpm');
    }
  });

  test('local install runs through node with the cli path', () => {
    const root = makeTempDir();
    try {
      const cliDir = path.join(root, 'node_modules', '@playwright', 'test');
      fs.mkdirSync(cliDir, { recursive: true });
      fs.writeFileSync(path.join(cliDir, 'cli.js'), '');
      const cli = resolveCli({ cwd: root, nodeExecutable: '/usr/bin/node' });
      assert.strictEqual(cli.source, 'local-install');
      assert.strictEqual(cli.executable, '/usr/bin/node');
      assert.deepStrictEqual(cli.argsPrefix, [path.join(cliDir, 'cli.js')]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('local CLI launched through the extension-host runtime uses Electron as Node', () => {
    const cli = {
      executable: process.execPath,
      argsPrefix: ['/workspace/node_modules/@playwright/test/cli.js'],
      source: 'local-install' as const,
    };
    assert.deepStrictEqual(
      environmentForCli(cli, { CUSTOM: 'value' }),
      { CUSTOM: 'value', ELECTRON_RUN_AS_NODE: '1' },
    );
  });

  test('package-manager CLI terminal environment is unchanged', () => {
    assert.deepStrictEqual(
      environmentForCli(packageManagerCommand('npm'), { CUSTOM: 'value' }),
      { CUSTOM: 'value' },
    );
  });

  test('injects PnP loader and require into NODE_OPTIONS when PnP files exist', () => {
    const root = makeTempDir();
    try {
      const pnpCjs = path.join(root, '.pnp.cjs');
      const pnpLoader = path.join(root, '.pnp.loader.mjs');
      fs.writeFileSync(pnpCjs, '');
      fs.writeFileSync(pnpLoader, '');
      const env = environmentForCli(packageManagerCommand('yarn'), {}, { cwd: root });
      assert.ok(env.NODE_OPTIONS?.includes(`--require "${pnpCjs}"`));
      assert.ok(env.NODE_OPTIONS?.includes('--experimental-loader'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
