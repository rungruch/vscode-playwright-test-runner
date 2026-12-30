import * as assert from 'assert';
import * as path from 'path';
import { extractJson, parseDiscoveryOutput, parseErrorLocation } from '../../core/discoveryParser';

const BASE = { id: '/ws/playwright.config.ts', cwd: '/ws', configFile: '/ws/playwright.config.ts' };

function report(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    config: { rootDir: '/ws', projects: [{ name: 'chromium' }, { name: 'firefox' }] },
    suites: [],
    errors: [],
    ...overrides,
  });
}

suite('discoveryParser', () => {
  test('parses a minimal empty report', () => {
    const model = parseDiscoveryOutput(report(), BASE);
    assert.strictEqual(model.id, BASE.id);
    assert.strictEqual(model.rootDir, path.resolve(BASE.cwd));
    assert.deepStrictEqual(model.projects, ['chromium', 'firefox']);
    assert.deepStrictEqual(model.files, []);
    assert.deepStrictEqual(model.errors, []);
  });

  test('retains project test directories outside the reported root', () => {
    const model = parseDiscoveryOutput(report({ config: { rootDir: '/ws/tests', projects: [
      { name: 'first', testDir: '/ws/tests' }, { name: 'second', testDir: '/sibling/custom-tests' },
    ] } }), BASE);
    assert.deepStrictEqual(model.testDirs, [
      path.resolve(BASE.cwd, '/sibling/custom-tests'),
      path.resolve(BASE.cwd, '/ws/tests'),
    ].sort());
  });

  test('parses nested suites with tests and project metadata', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'login.spec.ts',
          file: 'tests/login.spec.ts',
          suites: [
            {
              title: 'Login',
              file: 'tests/login.spec.ts',
              line: 3,
              column: 1,
              specs: [
                {
                  title: 'logs in',
                  id: 'spec-1',
                  file: 'tests/login.spec.ts',
                  line: 5,
                  column: 3,
                  tests: [
                    { projectName: 'chromium', status: 'passed' },
                    { projectName: 'firefox', status: 'passed' },
                  ],
                },
              ],
              suites: [
                {
                  title: 'nested',
                  file: 'tests/login.spec.ts',
                  line: 10,
                  column: 3,
                  specs: [
                    { title: 'deep test', id: 'spec-2', file: 'tests/login.spec.ts', line: 12, column: 5, tests: [{ projectName: 'chromium', expectedStatus: 'skipped' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }), BASE);

    assert.strictEqual(model.files.length, 1);
    const file = model.files[0];
    assert.strictEqual(file.relativeFile, path.join('tests', 'login.spec.ts'));
    assert.strictEqual(file.suites.length, 1);
    const suite = file.suites[0];
    assert.strictEqual(suite.title, 'Login');
    assert.strictEqual(suite.tests.length, 1);
    assert.strictEqual(suite.suites.length, 1);
    assert.strictEqual(suite.suites[0].title, 'nested');

    const test = suite.tests[0];
    assert.strictEqual(test.id, `${BASE.id}:spec-1`);
    assert.strictEqual(test.fullTitle, 'Login logs in');
    assert.deepStrictEqual(test.projects, ['chromium', 'firefox']);
    assert.strictEqual(test.location.line, 5);
    assert.strictEqual(test.skipped, false);

    const deep = suite.suites[0].tests[0];
    assert.strictEqual(deep.fullTitle, 'Login nested deep test');
    assert.strictEqual(deep.skipped, true);
    assert.deepStrictEqual(model.projects, ['chromium', 'firefox']);
  });

  test('reads declared skips across projects and canonicalizes reporter tags exactly once', () => {
    const file = 'login.spec.ts';
    const rows = [
      [{ status: 'skipped', expectedStatus: 'passed', results: [] }],
      [{ expectedStatus: 'skipped' }, { expectedStatus: 'passed' }],
      [{ expectedStatus: 'skipped' }, { expectedStatus: 'skipped' }],
      [], [{ status: 'skipped' }],
    ];
    const model = parseDiscoveryOutput(report({ suites: [{ title: file, file,
      specs: rows.map((tests, i) => ({ title: String(i), file, line: i + 1, tests,
        tags: ['suite', '@suite', 'test', '', null, '@', ' @smoke '] })) }] }), BASE);
    assert.deepStrictEqual(model.files[0].tests.map((test) => test.skipped), [false, false, true, false, false]);
    assert.deepStrictEqual(model.files[0].tests[0].tags, ['@suite', '@test', '@smoke']);
  });

  test('handles specs directly on the file suite (no describe)', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'plain.spec.ts',
          file: 'plain.spec.ts',
          specs: [
            { title: 'works', id: 's1', file: 'plain.spec.ts', line: 2, column: 1, tests: [{ projectName: 'chromium' }] },
          ],
        },
      ],
    }), BASE);
    assert.strictEqual(model.files.length, 1);
    assert.strictEqual(model.files[0].suites.length, 0);
    assert.strictEqual(model.files[0].tests.length, 1);
    assert.strictEqual(model.files[0].tests[0].fullTitle, 'works');
  });

  test('recognizes a nested root file suite by its rootDir-relative title', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'tests/nested/scoped.spec.ts',
          file: 'tests/nested/scoped.spec.ts',
          specs: [
            {
              title: 'top-level nested test',
              id: 'nested-top',
              file: 'tests/nested/scoped.spec.ts',
              line: 2,
              column: 1,
              tests: [{ projectName: 'chromium' }],
            },
          ],
          suites: [
            {
              title: 'nested suite',
              file: 'tests/nested/scoped.spec.ts',
              line: 4,
              column: 1,
              specs: [
                {
                  title: 'nested test',
                  id: 'nested-test',
                  file: 'tests/nested/scoped.spec.ts',
                  line: 5,
                  column: 3,
                  tests: [{ projectName: 'chromium' }],
                },
              ],
            },
          ],
        },
      ],
    }), BASE);

    assert.strictEqual(model.files.length, 1);
    const file = model.files[0];
    assert.strictEqual(file.relativeFile, path.join('tests', 'nested', 'scoped.spec.ts'));
    assert.deepStrictEqual(file.tests.map((test) => test.fullTitle), ['top-level nested test']);
    assert.deepStrictEqual(file.suites.map((suite) => suite.title), ['nested suite']);
    assert.deepStrictEqual(file.suites[0].tests.map((test) => test.fullTitle), ['nested suite nested test']);
  });

  test('does not confuse a nested describe named like the file with the root file suite', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'same-name.spec.ts',
          file: 'same-name.spec.ts',
          suites: [
            {
              title: 'same-name.spec.ts',
              file: 'same-name.spec.ts',
              line: 3,
              column: 1,
              specs: [
                {
                  title: 'keeps its suite',
                  id: 'same-name-test',
                  file: 'same-name.spec.ts',
                  line: 4,
                  column: 3,
                  tests: [{ projectName: 'chromium' }],
                },
              ],
            },
          ],
        },
      ],
    }), BASE);

    assert.deepStrictEqual(model.files[0].suites.map((suite) => suite.title), ['same-name.spec.ts']);
    assert.deepStrictEqual(
      model.files[0].suites[0].tests.map((test) => test.fullTitle),
      ['same-name.spec.ts keeps its suite'],
    );
  });

  test('keeps duplicate titles distinct via spec ids', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'dup.spec.ts',
          file: 'dup.spec.ts',
          specs: [
            { title: 'same title', id: 'a1', file: 'dup.spec.ts', line: 2, column: 1, tests: [] },
            { title: 'same title', id: 'a2', file: 'dup.spec.ts', line: 6, column: 1, tests: [] },
          ],
        },
      ],
    }), BASE);
    const [first, second] = model.files[0].tests;
    assert.strictEqual(first.title, second.title);
    assert.notStrictEqual(first.id, second.id);
    assert.strictEqual(first.location.line, 2);
    assert.strictEqual(second.location.line, 6);
  });

  test('generates fallback ids for specs without an id (dynamic tests)', () => {
    const model = parseDiscoveryOutput(report({
      suites: [
        {
          title: 'dynamic.spec.ts',
          file: 'dynamic.spec.ts',
          specs: [
            { title: 'case 1', file: 'dynamic.spec.ts', line: 4, column: 1, tests: [] },
            { title: 'case 2', file: 'dynamic.spec.ts', line: 5, column: 1, tests: [] },
          ],
        },
      ],
    }), BASE);
    const ids = model.files[0].tests.map((t) => t.id);
    assert.strictEqual(new Set(ids).size, 2);
    assert.ok(ids.every((id) => id.startsWith(`${BASE.id}:spec:`)));
  });

  test('collects projects from spec tests when config omits them', () => {
    const model = parseDiscoveryOutput(JSON.stringify({
      suites: [
        {
          title: 'p.spec.ts',
          file: 'p.spec.ts',
          specs: [
            { title: 't', id: 'x', file: 'p.spec.ts', line: 1, column: 1, tests: [{ projectName: 'webkit' }] },
          ],
        },
      ],
    }), BASE);
    assert.deepStrictEqual(model.projects, ['webkit']);
  });

  test('returns an error model for malformed output', () => {
    const model = parseDiscoveryOutput('not json at all', BASE);
    assert.strictEqual(model.files.length, 0);
    assert.strictEqual(model.errors.length, 1);
  });

  test('extracts JSON prefixed by npm noise', () => {
    const stdout = 'npm warn something\n> playwright test\n' + report();
    const parsed = extractJson(stdout);
    assert.ok(parsed);
    assert.strictEqual(parsed?.config?.rootDir, '/ws');
  });

  test('recognizes the report among leading and trailing config logs and escaped braces', () => {
    const message = 'value "}" and \\{ in a title';
    const stdout = 'dotenv { loading }\n{"debug":true}\n' + report({ errors: [{ message }] }) + '\ncleanup {"ok":true}';
    assert.deepStrictEqual(parseDiscoveryOutput(stdout, BASE).errors, [message]);
    assert.deepStrictEqual(parseDiscoveryOutput(stdout, BASE, 'file').errors, ['Playwright did not produce a JSON report.']);
    assert.strictEqual(extractJson('{"debug":true}\n' + '{"suites":['.repeat(2000)), undefined);
  });

  test('extractJson returns undefined for garbage', () => {
    assert.strictEqual(extractJson('hello world'), undefined);
    assert.strictEqual(extractJson(''), undefined);
    assert.strictEqual(extractJson('{}{}{'), undefined);
  });

  test('surfaces report errors', () => {
    const model = parseDiscoveryOutput(report({ errors: [{ message: 'Config file has an error' }] }), BASE);
    assert.deepStrictEqual(model.errors, ['Config file has an error']);
  });

  test('parses structured errors with explicit location', () => {
    const model = parseDiscoveryOutput(report({
      errors: [
        {
          message: 'SyntaxError: Unexpected token',
          location: { file: 'tests/broken.spec.ts', line: 12, column: 5 },
        },
      ],
    }), BASE);
    assert.strictEqual(model.structuredErrors?.length, 1);
    assert.deepStrictEqual(model.structuredErrors?.[0], {
      message: 'SyntaxError: Unexpected token',
      location: {
        file: path.resolve(BASE.cwd, 'tests/broken.spec.ts'),
        line: 12,
        column: 5,
      },
    });
  });

  test('resolves a relative report root and diagnostics against the owning workspace', () => {
    const cwd = path.resolve('Project A');
    const model = parseDiscoveryOutput(report({
      config: { rootDir: 'integration' },
      errors: [{ message: 'bad syntax', location: { file: 'cases/broken.spec.ts', line: 8, column: 2 } }],
    }), { ...BASE, cwd });
    assert.strictEqual(model.rootDir, path.join(cwd, 'integration'));
    assert.strictEqual(model.structuredErrors?.[0].location?.file, path.join(cwd, 'integration', 'cases', 'broken.spec.ts'));
  });

  test('retains the complete native path in both diagnostic formats, including spaces and drive letters', () => {
    const rootDir = path.resolve('unrelated');
    const file = path.resolve('Project A', 'tests (e2e)', 'broken.spec.ts');
    const expected = { file, line: 13, column: 7 };
    assert.deepStrictEqual(parseErrorLocation(`SyntaxError: ${file}: Unexpected token (13:7)`, { rootDir }), expected);
    assert.deepStrictEqual(parseErrorLocation(`Error: ${file}:13:7`, { rootDir }), expected);
  });

  test('parseErrorLocation extracts coordinates from syntax error messages', () => {
    const loc1 = parseErrorLocation(
      "SyntaxError: tests/test.spec.ts: Unexpected reserved word 'await'. (5:8)",
      { rootDir: '/ws' },
    );
    assert.deepStrictEqual(loc1, {
      file: path.resolve(BASE.cwd, 'tests/test.spec.ts'),
      line: 5,
      column: 8,
    });

    const loc2 = parseErrorLocation(
      'Error: /ws/tests/example.spec.ts:15:3',
      { rootDir: '/ws' },
    );
    assert.deepStrictEqual(loc2, {
      file: path.resolve(BASE.cwd, 'tests/example.spec.ts'),
      line: 15,
      column: 3,
    });
  });
});
