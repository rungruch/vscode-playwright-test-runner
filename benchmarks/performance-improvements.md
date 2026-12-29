# Performance Optimization Report & Benchmark Results

This report records the earlier indexing and result projection changes. See the [current Explorer benchmark](explorer-results.md) for the file and line index, updated measurements and worker experiment.

---

## 1. Summary of Changes

Four core modules were optimized without altering any external behavior, APIs, or data structures:

| File | Primary Changes |
| :--- | :--- |
| [`src/core/testIdentity.ts`](../src/core/testIdentity.ts) | 1. Per-index path resolution cache (`resolvedFiles`).<br>2. Single-pass key construction reusing `locKey` across exact, legacy, and location entries.<br>3. Null-delimited (`\0`) and unit-separated (`\x1f`) string keys replacing nested `JSON.stringify`.<br>4. Element-by-element array comparison (`sameTitlePath`) replacing JSON string comparisons in legacy candidate resolution. |
| [`src/core/companionLive.ts`](../src/core/companionLive.ts) | 1. Skip querying `initialIndex` during `applyPlan()` when `hasInitialTests` is false.<br>2. Per-tracker cache for normalized reporter file paths.<br>3. Single-pass $O(N)$ `materialize()` loop consolidating 8 separate array iterations into one.<br>4. Iterator-based first project retrieval (`state.projects.values().next().value`) replacing array allocation `[...state.projects][0]`. |
| [`src/core/companionReport.ts`](../src/core/companionReport.ts) | 1. File normalization cache in `withParsedReport()` for parsed tests and failures.<br>2. Direct speedups in `withParsedReport()` and `lookupTestRunStatus()` through optimized `SourceTestIndex`. |
| [`src/core/editorSelections.ts`](../src/core/editorSelections.ts) | 1. Template string key formatting in `collapseSelections()` replacing array allocation + `.join('\0')`.<br>2. Delimited title path joining (`\x1f`) replacing `JSON.stringify()` in collapsed selection title path deduplication. |

---

## 2. Why It Is Faster (Technical Deep-Dive)

### A. Eliminating Hundreds of Thousands of Filesystem Path Resolves
- **The Problem**: Node.js `path.resolve` and `path.normalize` perform string parsing, regex checking, boundary slicing, and path segment concatenation. In large test suites (e.g. 10,000–30,000 tests), all tests originate from a relatively small set of files (e.g. dozens to hundreds). Previously, every `add()`, `find()`, and report merge called `path.resolve` on every test item. Furthermore, in `SourceTestIndex.add()`, `locationKey` was called 3 separate times per item (inside `exactKey`, `legacyKey`, and `locationKey`), triggering up to 90,000+ path operations in a single run.
- **The Fix**:
  - `SourceTestIndex` maintains an instance-level `resolvedFiles` Map. The first time a file path is seen, it is resolved and normalized; subsequent calls are instant $O(1)$ hash lookups.
  - In `add()`, `this.locationKey(item)` is computed once and passed directly to `exactKey(item, locKey)` and `legacyKey(item, locKey)`.

### B. Removing Nested `JSON.stringify` in Hot Loops
- **The Problem**: The original `SourceTestIndex` generated keys via:
  ```js
  locationKey(item) {
    return JSON.stringify([item.file ? path.resolve(this.cwd, item.file) : '', item.line]);
  }
  key(item, structured) {
    return JSON.stringify([this.locationKey(item), structured ? item.column : undefined,
      structured && item.titlePath ? item.titlePath : legacyTitle(item.title)]);
  }
  ```
  `locationKey` produced a JSON-encoded string (e.g. `'["/path/file.ts",10]'`). `key` then created a new JavaScript array containing that JSON string, and called `JSON.stringify` *again*. This caused nested serialization, excessive string allocations, escaping overhead, and high garbage collection (GC) pressure.
  Additionally, legacy candidate matching filtered items with:
  ```js
  JSON.stringify(item.titlePath) === JSON.stringify(candidate.titlePath)
  ```
- **The Fix**:
  - Keys are constructed using fast null-delimited template strings: `${locKey}\0${item.column ?? ''}\0${titlePart}`.
  - This version joined title paths using the ASCII unit separator `\x1f`. That encoding can conflate distinct paths, including `[]` and `['']`. The current source index preserves segment boundaries.
  - Candidate comparison uses `sameTitlePath(a, b)`: checks reference equality and length first, then compares strings element-by-element without any string serialization or memory allocation.

### C. Consolidating 8 Array Loops into a Single Pass in `materialize()`
- **The Problem**: During live test execution, every status update calls `tracker.snapshot()`, which calls `materialize()`. For $N$ tests, `materialize()` ran:
  1. `tests = this.states.map(materializeTest)` (1st pass)
  2. `tests.reduce(...)` for `total` (2nd pass)
  3. `tests.reduce(...)` for `completedTests` (3rd pass)
  4. `tests.reduce(...)` for `activeTests` (4th pass)
  5. `tests.reduce(...)` for `passed` (5th pass)
  6. `tests.reduce(...)` for `failed` (6th pass)
  7. `tests.reduce(...)` for `skipped` (7th pass)
  8. `tests.filter(...)` for `flaky` (8th pass)
  9. `tests.find(...)` for `activeTitle` (linear search)
- **The Fix**:
  - Pre-allocates `tests = new Array(this.states.length)`.
  - Accumulates `totalRunsSum`, `completedTests`, `activeTests`, `passed`, `failed`, `skipped`, `flaky`, and `activeTitle` in a **single $O(N)$ loop**.

### D. Bypassing Empty Initial Index Lookups
- **The Problem**: When running tests from a fresh session (the standard case), `initialTests` is empty. During `applyPlan(event)`, the code called `this.initialIndex.find(test)` for every single test in the plan. Even though `initialIndex` had zero entries, `find()` still computed keys, resolved paths, and queried internal maps.
- **The Fix**: Track `hasInitialTests = initialTests.length > 0`. When false, `initialIndex.find(test)` is skipped entirely with zero overhead.

### E. Eliminating Unnecessary Array Copies
- `materializeTest()` previously used `[...state.projects][0]` to get the first project from a `Set<string>`. This allocated a full array copy of the Set on every materialized test. Replaced with `state.projects.values().next().value`, which reads the iterator directly without allocating an array.
- `collapseSelections()` in `editorSelections.ts` previously used `[selection.kind, path.normalize(...), ...].join('\0')`. Replaced with template literals and `\x1f`-delimited title paths.

---

## 3. Full Benchmark Results

### A. Core Benchmark (`npm run benchmark:core`)
Captured across 3 warmup runs and 7 measured runs on Node.js (Apple Silicon / macOS).

#### Comparison Table (Medians in Milliseconds)

| Test Count | Metric | Before | After | Improvement | Time Saved |
| :---: | :--- | :---: | :---: | :---: | :---: |
| **250** | **planMs** | 1.54 ms | **0.58 ms** | **2.66x faster** | -62.3% |
| | **lookupMs** | 1.18 ms | **0.70 ms** | **1.69x faster** | -40.7% |
| | **mergeMs** | 1.81 ms | **0.88 ms** | **2.06x faster** | -51.4% |
| | **generatedMs** | 0.17 ms | **0.09 ms** | **1.89x faster** | -47.1% |
| **1,000** | **planMs** | 6.21 ms | **2.22 ms** | **2.80x faster** | -64.3% |
| | **lookupMs** | 5.67 ms | **3.24 ms** | **1.75x faster** | -42.9% |
| | **mergeMs** | 7.92 ms | **3.50 ms** | **2.26x faster** | -55.8% |
| | **generatedMs** | 0.59 ms | **0.29 ms** | **2.03x faster** | -50.8% |
| **2,000** | **planMs** | 20.82 ms | **5.11 ms** | **4.07x faster** | **-75.5%** |
| | **lookupMs** | 18.42 ms | **4.93 ms** | **3.74x faster** | **-73.2%** |
| | **mergeMs** | 25.56 ms | **9.77 ms** | **2.62x faster** | **-61.8%** |
| | **generatedMs** | 1.51 ms | **0.51 ms** | **2.96x faster** | **-66.2%** |

#### Scaling Growth (1,000 → 2,000 Test Doubling)
| Metric | Before Optimization | After Optimization | Expected Ideal |
| :--- | :---: | :---: | :---: |
| **planMs** | 3.35x (superlinear) | **2.30x** | ~2.0x |
| **lookupMs** | 3.25x (superlinear) | **1.52x** | ~2.0x |
| **mergeMs** | 3.23x (superlinear) | **2.79x** | ~2.0x |
| **generatedMs** | 2.57x (superlinear) | **1.79x** | ~2.0x |

---

### B. Test Explorer Projection Benchmark (`npm run benchmark:explorer`)
Measured with `--sizes 1000,10000,30000 --warmup 4 --samples 11`.
Every iteration validates **100% semantic equivalence** against the frozen baseline (`benchmarks/baselines/explorer-results-before.cjs`) via `assert.deepStrictEqual`.

#### Complete Results Table

| Test Count | Scenario | Baseline (`before`) Median | Optimized (`after`) Median | Baseline P95 | Optimized P95 | Speedup vs Baseline |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| **1,000** | **cold-full** | 12.823 ms | **1.912 ms** | 15.839 ms | 3.099 ms | **6.71x** |
| | **live-full** | 18.927 ms | **0.185 ms** | 32.812 ms | 0.697 ms | **102.56x** |
| | **live-narrow-rerun** | 23.255 ms | **0.287 ms** | 29.772 ms | 1.379 ms | **81.10x** |
| | **inventory-replaced** | 19.297 ms | **1.155 ms** | 27.068 ms | 2.111 ms | **16.71x** |
| | **empty-history** | 0.039 ms | **0.000 ms** | 0.226 ms | 0.004 ms | **103.22x** |
| **10,000** | **cold-full** | 126.074 ms | **22.024 ms** | 134.797 ms | 25.781 ms | **5.72x** |
| | **live-full** | 126.438 ms | **1.551 ms** | 139.633 ms | 4.289 ms | **81.51x** |
| | **live-narrow-rerun** | 114.888 ms | **1.518 ms** | 123.673 ms | 3.935 ms | **75.67x** |
| | **inventory-replaced** | 129.518 ms | **8.669 ms** | 172.265 ms | 12.502 ms | **14.94x** |
| | **empty-history** | 0.401 ms | **0.001 ms** | 1.806 ms | 0.006 ms | **601.89x** |
| **30,000** | **cold-full** | 411.499 ms | **76.390 ms** | 449.148 ms | 92.804 ms | **5.39x** |
| | **live-full** | 400.106 ms | **4.983 ms** | 437.063 ms | 11.489 ms | **80.30x** |
| | **live-narrow-rerun** | 365.448 ms | **5.400 ms** | 396.100 ms | 9.921 ms | **67.67x** |
| | **inventory-replaced** | 411.471 ms | **27.336 ms** | 465.571 ms | 35.930 ms | **15.05x** |
| | **empty-history** | 1.384 ms | **0.002 ms** | 3.393 ms | 0.012 ms | **830.91x** |

#### Comparison vs Unoptimized Working Tree
Compared to the unoptimized candidate prior to these improvements:
- **1,000 cold-full**: dropped from **5.43 ms** to **1.91 ms** (**2.84x faster**)
- **10,000 cold-full**: dropped from **51.76 ms** to **22.02 ms** (**2.35x faster**)
- **10,000 inventory-replaced**: dropped from **16.43 ms** to **8.67 ms** (**1.90x faster**)
- **30,000 cold-full**: dropped from **171.74 ms** to **76.39 ms** (**2.25x faster**)
- **30,000 inventory-replaced**: dropped from **55.57 ms** to **27.34 ms** (**2.03x faster**)

---

## 4. Verification & Validation

1. **Semantic Equivalence**:
   - `scripts/benchmark-explorer.mjs` executes `assert.deepStrictEqual(outputs.after, outputs.before)` on every snapshot across all sizes and scenarios, asserting that the result map produced by the optimized code is byte-for-byte semantically identical to the baseline.
2. **Automated Unit Tests**:
   - `npm run test:unit`: 200 passing unit tests with 0 failures.
3. **Type & Linter Checks**:
   - `npm run check`:
     - TypeScript strict compilation (`tsc --noEmit --stableTypeOrdering`): 0 errors
     - TypeScript 6 verification (`tsc6 --noEmit`): 0 errors
     - ESLint (`eslint . --max-warnings 0`): 0 warnings
     - Knip unused export analysis: 0 issues
