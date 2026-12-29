#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { CompanionLiveRunTracker } = require('../out/core/companionLive.js');
const { lookupTestRunStatus, withParsedReport } = require('../out/core/companionReport.js');
const { editorSelectionsForFile } = require('../out/core/editorSelections.js');
const { FailedSelectionIndex } = require('../out/core/failedReruns.js');
const { ExplorerFilter } = require('../out/core/explorerFilter.js');
const { explorerTree } = require('../out/core/explorerTree.js');
const { verifyEditorSelection } = require('../out/core/selectionVerification.js');

const event = { version: 1, runId: 'benchmark' };
const summaryFor = total => ({
  id: 'benchmark', kind: 'companion-run', targetId: 'target', cwd: '/workspace', status: 'running',
  startedAt: 1, durationMs: 0, total, passed: 0, failed: 0, skipped: 0, flaky: 0,
  failures: [], args: [], selection: { files: [], titleFilters: [] }, projects: [],
});

const results = [];
for (const count of [250, 1000, 2000]) {
  const tests = Array.from({ length: count }, (_, index) => ({
    id: String(index), title: `suite › test ${index}`, titlePath: ['suite', `test ${index}`],
    file: '/workspace/example.spec.ts', line: index + 1, column: 1,
  }));
  const samples = [];
  for (let iteration = 0; iteration < 10; iteration++) {
    const tracker = new CompanionLiveRunTracker('/workspace');
    const start = performance.now();
    const planned = tracker.apply(summaryFor(count), [{ ...event, type: 'plan', total: count, tests }], 0);
    const planMs = performance.now() - start;
    const lookupStart = performance.now();
    for (const test of tests) {
      lookupTestRunStatus(planned, true, test.file, test.line - 1, test.titlePath, test.column);
    }
    const lookupMs = performance.now() - lookupStart;
    const parsed = {
      total: count, passed: count, failed: 0, skipped: 0, flaky: 0, durationMs: 1,
      failures: [], tests: tests.map(test => ({ ...test, status: 'passed' })),
    };
    const mergeStart = performance.now();
    const final = withParsedReport(planned, parsed);
    const mergeMs = performance.now() - mergeStart;
    const generatedStart = performance.now();
    const generated = editorSelectionsForFile({ id: 'target', cwd: '/workspace', rootDir: '/workspace',
      projects: [], errors: [], files: [{ id: 'file', file: tests[0].file, relativeFile: 'example.spec.ts', suites: [],
        tests: tests.map(test => ({ ...test, fullTitle: test.title, title: test.titlePath[1],
          location: { file: test.file, line: 1, column: 1 }, projects: [], tags: [], skipped: false })) }] }, tests[0].file, 'file:///workspace/example.spec.ts');
    const generatedMs = performance.now() - generatedStart;
    const request = { ...generated[1], titlePaths: generated[1].titlePaths.map((titles) => [...titles]) };
    const verifyStart = performance.now();
    const verified = verifyEditorSelection(request, generated);
    const verifyMs = performance.now() - verifyStart;
    assert.strictEqual(verified, generated[1]);
    assert.equal(generated.length, 2);
    assert.equal(generated[1].titlePaths.length, count);
    assert.equal(final.tests.length, count);
    assert.equal(final.passed, count);
    if (iteration >= 3) samples.push({ planMs, lookupMs, mergeMs, generatedMs, verifyMs });
  }
  const median = key => samples.map(sample => sample[key]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  results.push({ tests: count, planMs: median('planMs'), lookupMs: median('lookupMs'), mergeMs: median('mergeMs'), generatedMs: median('generatedMs'), verifyMs: median('verifyMs') });
}
console.log('Median milliseconds after 3 warmups and 7 measured runs; lookup includes building the snapshot index.');
console.table(results.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, key === 'tests' ? value : +value.toFixed(2)]))));
console.log('1,000 → 2,000 test growth:', Object.fromEntries(['planMs', 'lookupMs', 'mergeMs', 'generatedMs', 'verifyMs'].map(key => [key, +(results[2][key] / results[1][key]).toFixed(2)])));

// Use a fresh index per invocation and a shared index across all failures in one file.
function inventory(count, testsPerFile) {
  const files = Array.from({ length: count / testsPerFile }, (_, fileIndex) => {
    const relativeFile = `tests/accounts/login-${fileIndex}.spec.ts`;
    const file = `/workspace/${relativeFile}`;
    const tests = Array.from({ length: testsPerFile }, (_, i) => ({
      id: `${fileIndex}-${i}`, title: `test ${i}`, fullTitle: `suite test ${i}`,
      location: { file, line: i + 3, column: 3 }, projects: [], tags: ['@fast'], skipped: false,
    }));
    return { id: `file-${fileIndex}`, file, relativeFile, tests: [], suites: [
      { id: `suite-${fileIndex}`, title: 'suite', location: { file, line: 2, column: 1 }, suites: [], tests },
    ] };
  });
  return { id: 'config', cwd: '/workspace', rootDir: '/workspace', projects: [], errors: [], files };
}

function medianTime(fn) {
  const times = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    const check = fn(i);
    const elapsed = performance.now() - start;
    check();
    if (i >= 3) times.push(elapsed);
  }
  return +times.sort((a, b) => a - b)[3].toFixed(3);
}

console.log('Failed-test preparation includes file flattening, indexing and resolution of all failures in one file.');
console.table([100, 200, 400, 2000].map(count => {
  const model = inventory(count, count);
  const file = model.files[0].file;
  const failures = model.files[0].suites[0].tests.map(test => ({
    ...test.location, title: test.title, titlePath: ['suite', test.title],
  }));
  const prepareMs = medianTime(() => {
    const candidates = editorSelectionsForFile(model, file, `file://${file}`);
    const index = new FailedSelectionIndex(candidates);
    const resolved = failures.map(failure => index.resolve(failure));
    return () => resolved.forEach((result, i) => assert.equal(result.position.line, failures[i].line - 1));
  });
  return { failures: count, prepareMs };
}));

console.log('Explorer filter with 100 tests/file. First query builds the index. Changed queries reuse it.');
console.table([1000, 10000, 30000].map(count => {
  const model = inventory(count, 100);
  const nodes = explorerTree(model, 1, file => `file://${file}`);
  const project = (filter, query) => {
    const result = filter.project(nodes, query, model.cwd);
    return () => {
      assert.equal(result.total, count);
      assert.equal(result.matching, query ? count * 11 / 100 : count);
    };
  };
  const emptyMs = medianTime(() => project(new ExplorerFilter(), ''));
  const firstMs = medianTime(() => project(new ExplorerFilter(), '"test 9"'));
  const filter = new ExplorerFilter();
  project(filter, '"test 9"')();
  const changedMs = medianTime(i => project(filter, `"test ${i % 9 + 1}" @fast !absent-${i}`));
  const cachedMs = medianTime(() => project(filter, '"test 9"'));
  return { tests: count, emptyMs, firstMs, changedMs, cachedMs };
}));
