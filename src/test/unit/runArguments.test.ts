import * as assert from 'assert';
import * as path from 'path';
import {
  buildCompanionTestArguments,
  buildDebugArguments,
  buildDiscoveryArguments,
  buildChangedUiArguments,
  buildFlakeLabArguments,
  buildLastFailedUiArguments,
  buildTagArguments,
  buildUiArguments,
  combineFilters,
  companionCommandPreview,
  escapeRegExp,
  fullTitleFilter,
  resolveFlakeLabRepeatEach,
  suiteTitleFilter,
} from '../../core/runArguments';
import { extractPlaywrightTerminalCommand } from '../../core/terminalLink';
import { quoteForTerminal } from '../../core/terminalQuote';

suite('runArguments', () => {
  test('previews a nested config and sibling tests without changing the execution arguments', () => {
    const workspace = path.resolve('my workspace');
    const cwd = path.join(workspace, 'app1', 'configs');
    const file = path.join(workspace, 'app1', 'tests', 'app1.spec.ts');
    const args = buildCompanionTestArguments({ files: [file], titleFilters: [] },
      { cwd, configFile: path.join(cwd, 'playwright.config.ts') });
    const original = [...args];
    const command = companionCommandPreview(args, cwd, workspace);
    const filter = process.platform === 'win32' ? '[/\\\\]app1[/\\\\]tests[/\\\\]app1\\.spec\\.ts$' : '/app1/tests/app1\\.spec\\.ts$';
    assert.strictEqual(command, quoteForTerminal('npx', ['playwright', 'test', '--config', 'playwright.config.ts', filter]));
    assert.match(file, new RegExp(filter));
    assert.doesNotMatch(path.join(workspace, 'app2', 'tests', 'app1.spec.ts'), new RegExp(filter));
    assert.deepStrictEqual(args, original);
  });

  test('preserves locations, title filters and run options in a configless command preview', () => {
    const cwd = path.resolve('workspace');
    const file = path.join(cwd, 'tests', 'my [login].spec.ts');
    const grep = fullTitleFilter(["admin's login"], file);
    const args = buildCompanionTestArguments({ files: [file], locations: [{ file, line: 12, column: 4 }], titleFilters: [grep] },
      { cwd, projects: ['Desktop Chrome'], headed: true });
    const command = companionCommandPreview(args, cwd, cwd);
    assert.ok(!command.includes('--reporter'));
    assert.ok(command.includes(':12:4'));
    if (process.platform !== 'win32') {
      const tokens = extractPlaywrightTerminalCommand(command)?.args;
      assert.deepStrictEqual(tokens, ['test', '/tests/my \\[login\\]\\.spec\\.ts$:12:4', '--project', 'Desktop Chrome', '--grep', grep, '--headed']);
    }
  });

  test('matches complete literal tags, including punctuation, without matching longer tags', () => {
    for (const tag of ['@smoke', '@release.1', '@auth-api']) {
      const args = buildTagArguments('ui', tag, { cwd: '/ws' });
      const regex = new RegExp(args[args.indexOf('--grep') + 1]);
      assert.ok(regex.test(`file.spec.ts suite test ${tag} @other`));
      assert.ok(!regex.test(`file.spec.ts suite test ${tag}-long`));
      assert.ok(!regex.test(`file.spec.ts suite test ${tag.replace('.', 'X')}-long`));
    }
    const args = buildTagArguments('debug', '@release.1', { cwd: '/ws' });
    assert.ok(!new RegExp(args.at(-1)!).test('test @releaseX1'));
  });

  test('retains per-file lines and columns and qualifies titles by their full relative file', () => {
    const args = buildCompanionTestArguments({ files: ['/ws/a/same.spec.ts', '/ws/b/same.spec.ts'],
      locations: [{ file: '/ws/a/same.spec.ts', line: 4, column: 3 }, { file: '/ws/b/same.spec.ts', line: 9 }],
      titleFilters: [fullTitleFilter(['foo', 'bar'], '/ws/a/same.spec.ts', '/ws')] }, { cwd: '/ws' });
    assert.strictEqual(args[0], 'test');
    assert.ok(args[1].endsWith(':4:3'));
    assert.ok(args[2].endsWith(':9'));
    const fileRegex = new RegExp(args[1].slice(0, -4));
    assert.ok(fileRegex.test('/ws/a/same.spec.ts'));
    assert.ok(fileRegex.test('\\ws\\a\\same.spec.ts'));
    assert.ok(!fileRegex.test('/other/ws/a/same.spec.ts'));
    assert.ok(!fileRegex.test('/ws/a/same.spec.ts.backup'));
    const regex = new RegExp(args.at(-1)!);
    assert.ok(regex.test('chromium a/same.spec.ts foo bar'));
    assert.ok(!regex.test('chromium b/same.spec.ts foo bar'));
  });
  test('escapes regex metacharacters', () => {
    assert.strictEqual(escapeRegExp('a.b(c)d[e]f$g^h*i+j?k\\l|m'), 'a\\.b\\(c\\)d\\[e\\]f\\$g\\^h\\*i\\+j\\?k\\\\l\\|m');
  });

  test('builds prefix-, separator-, and tag-tolerant title-path filters', () => {
    const file = '/ws/tests/login.spec.ts';
    const testFilter = fullTitleFilter(['Login flow (fast)', 'logs in'], file);
    const suiteFilter = suiteTitleFilter(['Login flow (fast)', 'nested'], file);

    assert.match(
      'chromium tests/login.spec.ts Login flow (fast) logs in @smoke @auth',
      new RegExp(testFilter),
    );
    assert.match(
      'webkit tests/login.spec.ts Login flow (fast) › nested › rejects bad password @auth',
      new RegExp(suiteFilter),
    );
  });

  test('handles JSON reporter titlePath containing leading empty string and filename without duplication', () => {
    const file = '/ws/tests/calendar_single.spec.ts';
    const jsonTitlePath = ['', 'tests/calendar_single.spec.ts', 'Verify Single Calendar UI', 'Verify Popover Calendar Container'];
    const filter = fullTitleFilter(jsonTitlePath, file);
    assert.match(
      'chromium tests/calendar_single.spec.ts Verify Single Calendar UI Verify Popover Calendar Container @calendar',
      new RegExp(filter),
    );
    assert.match(
      'calendar_single.spec.ts › Verify Single Calendar UI › Verify Popover Calendar Container @calendar',
      new RegExp(filter),
    );
  });

  test('keeps exact title-path boundaries for generated cases', () => {
    const file = '/ws/tests/generated.spec.ts';
    const exact = new RegExp(fullTitleFilter(['admin'], file));
    assert.match('chromium tests/generated.spec.ts admin', exact);
    assert.doesNotMatch('chromium tests/generated.spec.ts superadmin', exact);
    assert.doesNotMatch('chromium tests/generated.spec.ts super admin', exact);

    const nested = new RegExp(fullTitleFilter(['foo', 'bar'], file));
    assert.match('webkit tests/generated.spec.ts foo bar', nested);
    assert.doesNotMatch('webkit tests/generated.spec.ts foobar', nested);
    assert.doesNotMatch('webkit tests/generated.spec.ts foo something bar', nested);
  });

  test('allows Playwright describe tags between title-path segments', () => {
    const file = '/ws/tests/tagged.spec.ts';
    const filter = new RegExp(fullTitleFilter(['group', 'nested', 'works'], file));
    assert.match(
      'chromium tests/tagged.spec.ts group @suite nested @nested works @test',
      filter,
    );
    assert.doesNotMatch(
      'chromium tests/tagged.spec.ts group @suite nested @nested also works @test',
      filter,
    );
  });

  test('combines multiple title filters into an alternation', () => {
    assert.strictEqual(combineFilters(['^a$', '^b$']), '(?:^a$)|(?:^b$)');
    assert.strictEqual(combineFilters(['^a$']), '^a$');
  });

  test('builds discovery arguments', () => {
    assert.deepStrictEqual(
      buildDiscoveryArguments({ configFile: '/ws/playwright.config.ts' }),
      ['test', '--list', '--reporter=json', '--config', '/ws/playwright.config.ts'],
    );
    assert.deepStrictEqual(buildDiscoveryArguments({}), ['test', '--list', '--reporter=json']);
    assert.deepStrictEqual(
      buildDiscoveryArguments({
        configFile: '/ws/playwright.config.ts',
        cwd: '/ws',
        files: ['/ws/tests/login[smoke].spec.ts'],
      }),
      ['test', '--list', '--reporter=json', '--config', '/ws/playwright.config.ts', '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\[smoke\\]\\.spec\\.ts$'],
    );
    assert.deepStrictEqual(
      buildDiscoveryArguments({ files: ['C:\\work space\\tests\\login.spec.ts'] }),
      ['test', '--list', '--reporter=json', '^C:[/\\\\]work space[/\\\\]tests[/\\\\]login\\.spec\\.ts$'],
    );
  });

  test('isolates the exact file across discovery, normal runs, Inspector and UI', () => {
    const file = '/ws/login[1].spec.ts';
    const selection = { files: [file], titleFilters: [], line: 5 };
    const options = { cwd: '/ws' };
    const discovery = buildDiscoveryArguments({ ...options, files: [file] }).at(-1)!;
    for (const build of [buildCompanionTestArguments, buildDebugArguments, buildUiArguments]) {
      assert.strictEqual(build(selection, options).at(-1), `${discovery}:5`);
    }
    const regex = new RegExp(discovery);
    assert.match(file, regex);
    assert.match(file.replaceAll('/', '\\'), regex);
    for (const other of ['/ws/admin-login[1].spec.ts', '/ws/nested/login[1].spec.ts', '/other' + file, file + '.bak']) {
      assert.doesNotMatch(other, regex);
    }
  });

  test('builds scoped Playwright UI arguments with CLI projects', () => {
    assert.deepStrictEqual(
      buildUiArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: ['Login flow'] },
        {
          configFile: '/ws/playwright.config.ts',
          cwd: '/ws',
          projects: ['chromium', 'webkit'],
          extraOptions: ['--headed'],
        },
      ),
      [
        'test', '--ui',
        '--config', '/ws/playwright.config.ts',
        '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$',
        '--project', 'chromium',
        '--project', 'webkit',
        '--headed',
        '--grep', 'Login flow',
      ],
    );
  });

  test('builds scoped Inspector arguments', () => {
    assert.deepStrictEqual(
      buildDebugArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: ['Login succeeds(?:\\s+@\\S+)*$'] },
        { configFile: '/ws/playwright.config.ts', cwd: '/ws', projects: ['chromium'] },
      ),
      [
        'test', '--debug',
        '--config', '/ws/playwright.config.ts',
        '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$',
        '--project', 'chromium',
        '--grep', 'Login succeeds(?:\\s+@\\S+)*$',
      ],
    );
  });

  test('forces a browser for configless Inspector runs', () => {
    assert.deepStrictEqual(
      buildDebugArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: [] },
        { cwd: '/ws', browser: 'firefox' },
      ),
      ['test', '--debug', '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$', '--browser', 'firefox'],
    );
  });

  test('preserves config, cwd, and file paths containing spaces as argument tokens', () => {
    assert.deepStrictEqual(
      buildDebugArguments(
        { files: ['/work space/e2e tests/login.spec.ts'], titleFilters: [] },
        {
          configFile: '/work space/configs/playwright custom.config.ts',
          cwd: '/work space',
          extraOptions: ['--timeout=2500'],
        },
      ),
      [
        'test', '--debug',
        '--config', '/work space/configs/playwright custom.config.ts',
        '^[/\\\\]work space[/\\\\]e2e tests[/\\\\]login\\.spec\\.ts$',
        '--timeout=2500',
      ],
    );
  });

  test('keeps file paths outside cwd absolute', () => {
    const args = buildUiArguments(
      { files: ['/elsewhere/x.spec.ts'], titleFilters: [] },
      { cwd: '/ws' },
    );
    assert.ok(args.includes('^[/\\\\]elsewhere[/\\\\]x\\.spec\\.ts$'));
  });

  test('escapes portable Inspector/UI file regexes', () => {
    assert.deepStrictEqual(
      buildDebugArguments(
        { files: ['/ws/tests/metachar[smoke]+.spec.ts'], titleFilters: [] },
        { cwd: '/ws' },
      ),
      ['test', '--debug', '^[/\\\\]ws[/\\\\]tests[/\\\\]metachar\\[smoke\\]\\+\\.spec\\.ts$'],
    );
    assert.deepStrictEqual(
      buildUiArguments(
        { files: ['C:\\work space\\tests\\login.spec.ts'], titleFilters: [] },
        { cwd: '/ws' },
      ),
      ['test', '--ui', '^C:[/\\\\]work space[/\\\\]tests[/\\\\]login\\.spec\\.ts$'],
    );
  });

  test('builds a Playwright file:line filter for generated cases', () => {
    const args = buildDebugArguments(
      { files: ['/ws/tests/dynamic.spec.ts'], titleFilters: [], line: 17 },
      { cwd: '/ws', projects: ['chromium'] },
    );
    assert.deepStrictEqual(args, [
      'test', '--debug',
      '^[/\\\\]ws[/\\\\]tests[/\\\\]dynamic\\.spec\\.ts$:17',
      '--project', 'chromium',
    ]);
  });

  test('keeps the source line when an exact generated case also has a title filter', () => {
    const args = buildDebugArguments(
      {
        files: ['/ws/tests/dynamic.spec.ts'],
        titleFilters: ['Dynamic case.*second(?:\\s+@\\S+)*$'],
        line: 17,
      },
      { cwd: '/ws' },
    );
    assert.deepStrictEqual(args, [
      'test', '--debug',
      '^[/\\\\]ws[/\\\\]tests[/\\\\]dynamic\\.spec\\.ts$:17',
      '--grep', 'Dynamic case.*second(?:\\s+@\\S+)*$',
    ]);
  });

  test('builds Flake Lab defaults after scoped file, project, and grep arguments', () => {
    assert.deepStrictEqual(
      buildFlakeLabArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: ['Login flow'], line: 12 },
        {
          configFile: '/ws/playwright.config.ts',
          cwd: '/ws',
          projects: ['chromium'],
          extraOptions: ['--headed'],
          repeatEach: 10,
          workers: 1,
          retries: 1,
          trace: 'on',
          failOnFlakyTests: true,
        },
      ),
      [
        'test', '--config', '/ws/playwright.config.ts', '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$:12',
        '--project', 'chromium', '--grep', 'Login flow',
        '--repeat-each', '10', '--workers', '1', '--retries', '1', '--trace', 'on',
        '--fail-on-flaky-tests', '--headed',
      ],
    );
  });

  test('builds companion and Flake Lab arguments with forced browser flag when no projects configured', () => {
    assert.deepStrictEqual(
      buildCompanionTestArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: [] },
        { cwd: '/ws', browser: 'firefox' },
      ),
      ['test', '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$', '--browser=firefox'],
    );
    assert.deepStrictEqual(
      buildFlakeLabArguments(
        { files: ['/ws/tests/login.spec.ts'], titleFilters: [] },
        {
          cwd: '/ws',
          browser: 'webkit',
          repeatEach: 3,
          workers: 1,
          retries: 0,
          trace: 'off',
          failOnFlakyTests: false,
        },
      ),
      [
        'test', '^[/\\\\]ws[/\\\\]tests[/\\\\]login\\.spec\\.ts$', '--browser=webkit',
        '--repeat-each', '3', '--workers', '1', '--retries', '0', '--trace', 'off',
      ],
    );
  });

  test('builds target-scoped changed and last-failed UI arguments', () => {
    const options = {
      configFile: '/ws/playwright.config.ts',
      cwd: '/ws',
      projects: ['chromium'],
      uiHost: '0.0.0.0',
      uiPort: 8080,
    };
    assert.deepStrictEqual(
      buildChangedUiArguments(options, 'origin/main'),
      [
        'test', '--ui', '--config', '/ws/playwright.config.ts', '--project', 'chromium',
        '--ui-host', '0.0.0.0', '--ui-port', '8080', '--only-changed', 'origin/main',
      ],
    );
    assert.deepStrictEqual(
      buildLastFailedUiArguments(options),
      [
        'test', '--ui', '--config', '/ws/playwright.config.ts', '--project', 'chromium',
        '--ui-host', '0.0.0.0', '--ui-port', '8080', '--last-failed',
      ],
    );
  });

  test('puts a discovered tag in one structured grep token for UI and Inspector', () => {
    const options = { cwd: '/ws', projects: ['webkit'] };
    assert.deepStrictEqual(
      buildTagArguments('ui', '@smoke', options),
      ['test', '--ui', '--project', 'webkit', '--grep', '(?:^|\\s)@smoke(?=\\s|$)'],
    );
    assert.deepStrictEqual(
      buildTagArguments('debug', '@auth-api', options),
      ['test', '--debug', '--project', 'webkit', '--grep', '(?:^|\\s)@auth-api(?=\\s|$)'],
    );
  });

  test('resolves Flake Lab size presets to repetition counts', () => {
    assert.strictEqual(resolveFlakeLabRepeatEach('quick'), 3);
    assert.strictEqual(resolveFlakeLabRepeatEach('standard'), 10);
    assert.strictEqual(resolveFlakeLabRepeatEach('deep'), 25);
    assert.strictEqual(resolveFlakeLabRepeatEach('custom', 15), 15);
    assert.strictEqual(resolveFlakeLabRepeatEach(undefined, 8), 8);
  });

  test('injects --update-snapshots into companion and interactive arguments', () => {
    const companionAll = buildCompanionTestArguments(
      { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      { cwd: '/ws', updateSnapshots: true },
    );
    assert.ok(companionAll.includes('--update-snapshots'));

    const companionMissing = buildCompanionTestArguments(
      { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      { cwd: '/ws', updateSnapshots: 'missing' },
    );
    assert.ok(companionMissing.includes('--update-snapshots=missing'));

    const companionNone = buildCompanionTestArguments(
      { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      { cwd: '/ws', updateSnapshots: 'none' },
    );
    assert.ok(companionNone.includes('--update-snapshots=none'));

    const uiAll = buildUiArguments(
      { files: ['/ws/tests/example.spec.ts'], titleFilters: [] },
      { cwd: '/ws', updateSnapshots: 'all' },
    );
    assert.ok(uiAll.includes('--update-snapshots=all'));
  });

  test('preserves config defaults and passes every snapshot mode explicitly', () => {
    const selection = { files: ['/ws/tests/example.spec.ts'], titleFilters: [] };
    for (const build of [buildCompanionTestArguments, buildUiArguments, buildDebugArguments]) {
      for (const mode of ['all', 'changed', 'missing', 'none'] as const) {
        const args = build(selection, { cwd: '/ws', updateSnapshots: mode });
        assert.deepStrictEqual(args.filter(arg => arg.startsWith('--update-snapshots')), [`--update-snapshots=${mode}`]);
      }
      for (const mode of ['config', undefined] as const) {
        assert.ok(!build(selection, { cwd: '/ws', updateSnapshots: mode }).some(arg => arg.startsWith('--update-snapshots')));
      }
    }
  });
});
