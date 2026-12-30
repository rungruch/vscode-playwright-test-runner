#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const rootDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const reporterPath = path.join(rootDirectory, 'dist', 'companionReporter.cjs');
const eventPrefix = '\u001ePLAYWRIGHT_CODELENS_EVENT:';

await fs.access(reporterPath);

const fixtures = [
  {
    name: 'Playwright 1.62',
    directory: path.join(rootDirectory, 'fixtures', 'basic'),
    args: ['test', 'tests/example.spec.ts', '--workers=5', '--repeat-each=2'],
    expectedTotal: 10,
    minimumConcurrency: 2,
    snapshotModes: true,
  },
  {
    name: 'Playwright 1.38',
    directory: path.join(rootDirectory, 'fixtures', 'pw138'),
    args: ['test', '--workers=2', '--repeat-each=2'],
    expectedTotal: 2,
    minimumConcurrency: 1,
    snapshotModes: false,
  },
];

for (const fixture of fixtures) {
  await verifyExactFileScope(fixture);
  await verifyProjectReporters(fixture);
  await verifyFixture(fixture, false);
  await verifyFixture(fixture, true);
  await verifyFailureColors(fixture);
  await verifySnapshotModes(fixture);
}

console.log('Companion reporter compatibility checks passed.');

async function verifyProjectReporters(fixture) {
  const require = createRequire(import.meta.url);
  const { parseCompanionJsonReport } = require('../out/core/companionReport.js');
  const { projectReporterEnvironment } = require('../out/core/companionLive.js');
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-reporters-')));
  try {
    const cli = path.join(fixture.directory, 'node_modules', 'playwright', 'cli.js');
    const configDir = path.join(directory, 'project');
    const config = path.join(configDir, 'playwright.config.ts');
    const defaultReport = path.join(directory, 'playwright-report', 'index.html');
    const report = path.join(configDir, 'custom html', 'index.html');
    const json = path.join(directory, 'project.json');
    const resultFile = path.join(directory, 'companion.json');
    await fs.mkdir(path.join(configDir, 'tests', 'nested'), { recursive: true });
    await fs.writeFile(path.join(directory, 'package.json'), '{}');
    await fs.writeFile(config, `export default {
      testDir: './tests',
      reporter: process.env.PROJECT_REPORTER === 'custom'
        ? [['html', { outputFolder: 'custom html', open: 'always' }], ['json', { outputFile: ${JSON.stringify(json)} }]]
        : process.env.PROJECT_REPORTER,
    };`);
    await fs.writeFile(path.join(configDir, 'tests', 'nested', 'example.spec.ts'),
      `const { test } = require(${JSON.stringify(path.join(fixture.directory, 'node_modules', '@playwright', 'test'))});
       test.describe('suite', () => test('example', () => { throw Error('intentional failure'); }));`);
    for (const reporter of ['list', 'custom', 'html']) {
      const runId = `project-reporters-${reporter}`;
      const result = await run(process.execPath, [cli, 'test', '--config', config, '--trace=on'], {
        cwd: directory, timeout: 30_000,
        env: { ...process.env, PROJECT_REPORTER: reporter, PLAYWRIGHT_CODELENS_RUN_ID: runId,
          ...projectReporterEnvironment(reporterPath, resultFile) },
      });
      assert.equal(result.code, 1, `${fixture.name} intentional failure: ${result.stderr}`);
      assert.equal(reporterEvents(result.stdout, runId).filter(event => event.type === 'testEnd').length, 1);
      const summary = parseCompanionJsonReport(await fs.readFile(resultFile, 'utf8'));
      assert.deepEqual(summary.failures[0].titlePath, ['suite', 'example']);
      assert.match(summary.failures[0].message, /intentional failure/);
      assert.ok(summary.tests[0].tracePaths?.length);
      if (reporter === 'html') {
        assert.match(await fs.readFile(defaultReport, 'utf8'), /Playwright Test Report/);
      } else {
        await assert.rejects(fs.access(defaultReport), { code: 'ENOENT' });
      }
      if (reporter === 'custom') {
        assert.match(await fs.readFile(report, 'utf8'), /Playwright Test Report/);
        const project = parseCompanionJsonReport(await fs.readFile(json, 'utf8'));
        assert.deepEqual(summary.tests, project.tests);
      }
      await fs.unlink(resultFile);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function verifyExactFileScope(fixture) {
  const require = createRequire(import.meta.url);
  const { buildCompanionTestArguments, buildDiscoveryArguments } = require('../out/core/runArguments.js');
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-exact-')));
  try {
    const cli = path.join(fixture.directory, 'node_modules', 'playwright', 'cli.js');
    const spec = path.join(directory, 'login.spec.js');
    await fs.mkdir(path.join(directory, 'nested'));
    for (const file of [spec, path.join(directory, 'admin-login.spec.js'), path.join(directory, 'nested', 'login.spec.js')]) {
      await fs.writeFile(file, `const { test } = require(${JSON.stringify(path.join(fixture.directory, 'node_modules', '@playwright', 'test'))});\n`
        + `test('same name', () => {});\n`);
    }
    const options = { cwd: directory };
    const discovery = buildDiscoveryArguments({ ...options, files: [spec] });
    const selected = buildCompanionTestArguments({ files: [spec], line: 2, titleFilters: ['same name'] }, options);
    for (const args of [discovery, [...selected, '--list', '--reporter=json']]) {
      const result = await run(process.execPath, [cli, ...args], options);
      assert.equal(result.code, 0, result.stderr || result.stdout);
      assert.deepEqual(JSON.parse(result.stdout).suites.map((suite) => suite.file), ['login.spec.js'], fixture.name);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function verifyFailureColors(fixture) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-colored-failure-'));
  try {
    const config = path.join(directory, 'playwright.config.cjs');
    await fs.writeFile(config, `module.exports = { testDir: ${JSON.stringify(directory)}, outputDir: ${JSON.stringify(path.join(directory, 'results'))} };`);
    await fs.writeFile(path.join(directory, 'color.spec.js'),
      `const { test, expect } = require(${JSON.stringify(path.join(fixture.directory, 'node_modules', '@playwright', 'test'))});\n`
      + `test('colored assertion failure', () => { expect('actual').toBe('expected'); });\n`);
    const result = await run(process.execPath, [path.join(fixture.directory, 'node_modules', 'playwright', 'cli.js'),
      'test', '--config', config, '--reporter=list'], {
      cwd: fixture.directory,
      env: { ...process.env, FORCE_COLOR: '1', NO_COLOR: undefined, DEBUG_COLORS: undefined, PLAYWRIGHT_FORCE_TTY: '0' },
    });
    assert.equal(result.code, 1, `${fixture.name} intentional assertion failure`);
    assert.ok(result.stdout.includes('Expected:') && result.stdout.includes('Received:'), `${fixture.name} assertion diff`);
    assert.ok(result.stdout.includes('toBe') && result.stdout.includes('color.spec.js'), `${fixture.name} source code frame`);
    assert.ok(result.stdout.includes('\x1b[31m'), `${fixture.name} red failure output`);
    assert.ok(result.stdout.includes('\x1b[32m'), `${fixture.name} green expected value`);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function verifyFixture(fixture, collectSteps) {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-codelens-reporter-test-'));
  try {
    const cliPath = path.join(fixture.directory, 'node_modules', 'playwright', 'cli.js');
    const runId = `reporter-${path.basename(temporaryDirectory)}`;
    const resultFile = path.join(temporaryDirectory, 'result.json');
    const result = await run(process.execPath, [
      cliPath,
      ...fixture.args,
      `--reporter=list,json,${reporterPath}`,
    ], {
      cwd: fixture.directory,
      env: {
        ...process.env,
        PLAYWRIGHT_CODELENS_RUN_ID: runId,
        PLAYWRIGHT_CODELENS_STEPS: collectSteps ? '1' : '0',
        FORCE_COLOR: '1',
        NO_COLOR: undefined,
        DEBUG_COLORS: undefined,
        PLAYWRIGHT_FORCE_TTY: '0',
        PLAYWRIGHT_JSON_OUTPUT_NAME: resultFile,
      },
    });

    assert.equal(result.code, 0, `${fixture.name} run failed:\n${result.stderr}\n${result.stdout}`);
    assert.ok(result.stdout.includes('\x1b['), `${fixture.name} preserves reporter colors`);
    assert.ok(!new RegExp(`${String.fromCharCode(27)}\\[\\d*[AFGK]`).test(result.stdout), `${fixture.name} does not rewrite completed lines`);
    const events = reporterEvents(result.stdout, runId);
    const plan = events.filter((event) => event.type === 'plan');
    const begins = events.filter((event) => event.type === 'testBegin');
    const ends = events.filter((event) => event.type === 'testEnd');
    assert.equal(plan.length, 1, `${fixture.name} must emit one plan event`);
    assert.equal(plan[0].total, fixture.expectedTotal, `${fixture.name} plan total`);
    assert.equal(begins.length, fixture.expectedTotal, `${fixture.name} begin count`);
    assert.equal(ends.length, fixture.expectedTotal, `${fixture.name} end count`);
    const stepBegins = events.filter(event => event.type === 'stepBegin');
    const stepEnds = events.filter(event => event.type === 'stepEnd');
    if (collectSteps) {
      assert.ok(stepBegins.length > 0, `${fixture.name} emits located steps when enabled`);
      assert.equal(new Set(stepBegins.map(step => step.stepId)).size, stepBegins.length, 'each step gets a unique ID');
      assert.deepEqual(stepEnds.map(step => step.stepId).sort(), stepBegins.map(step => step.stepId).sort(), 'step ends match begins');
    } else {
      assert.equal(stepBegins.length + stepEnds.length, 0, `${fixture.name} disabled decorations emit no step frames`);
    }
    assert.ok(maximumConcurrency(events) >= fixture.minimumConcurrency, `${fixture.name} concurrency events`);
    await fs.access(resultFile);
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function verifySnapshotModes(fixture) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-snapshot-modes-'));
  try {
    const config = path.join(directory, 'playwright.config.cjs');
    const spec = path.join(directory, 'snapshot.spec.js');
    const snapshotDirectory = `${spec}-snapshots`;
    const baseline = path.join(snapshotDirectory, `value-${process.platform}.txt`);
    await fs.mkdir(snapshotDirectory);
    await fs.writeFile(config, `module.exports = { testDir: ${JSON.stringify(directory)}, updateSnapshots: 'all', outputDir: ${JSON.stringify(path.join(directory, 'results'))} };`);
    await fs.writeFile(spec, `const { test, expect } = require(${JSON.stringify(path.join(fixture.directory, 'node_modules', '@playwright', 'test'))});\n`
      + `test('snapshot mode', () => expect('actual').toMatchSnapshot('value.txt'));\n`);
    const cli = path.join(fixture.directory, 'node_modules', 'playwright', 'cli.js');
    for (const mode of fixture.snapshotModes ? ['none', 'all', 'config'] : ['update', 'config']) {
      await fs.writeFile(baseline, 'previous');
      const result = await run(process.execPath, [cli, 'test', '--config', config, '--reporter=line',
        ...(mode === 'config' ? [] : mode === 'update' ? ['--update-snapshots'] : [`--update-snapshots=${mode}`])],
      { cwd: fixture.directory, env: process.env });
      assert.ok(!result.stderr.includes('unknown option'), `${fixture.name} ${mode} uses supported CLI arguments`);
      assert.equal(result.code, mode === 'none' ? 1 : 0, `${fixture.name} ${mode}: ${result.stdout}\n${result.stderr}`);
      assert.equal(await fs.readFile(baseline, 'utf8'), mode === 'none' ? 'previous' : 'actual', `${fixture.name} ${mode} snapshot contents`);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function run(executable, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { ...options, shell: false });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => (stdout += data.toString('utf8')));
    child.stderr.on('data', (data) => (stderr += data.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function reporterEvents(output, runId) {
  const events = [];
  for (const fragment of output.split(eventPrefix).slice(1)) {
    const lineEnd = fragment.indexOf('\n');
    if (lineEnd < 0) {
      continue;
    }
    const event = JSON.parse(fragment.slice(0, lineEnd));
    if (event.version === 1 && event.runId === runId) {
      events.push(event);
    }
  }
  return events;
}

function maximumConcurrency(events) {
  let active = 0;
  let maximum = 0;
  for (const event of events) {
    if (event.type === 'testBegin') {
      active++;
      maximum = Math.max(maximum, active);
    } else if (event.type === 'testEnd') {
      active--;
    }
  }
  return maximum;
}
