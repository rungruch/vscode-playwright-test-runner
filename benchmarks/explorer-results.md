# Test Explorer result projection benchmark

This benchmark measures the synchronous work that maps companion run snapshots onto Test Explorer test, suite, file, and folder decorations. It excludes Playwright CLI execution, filesystem discovery, fixture construction, and VS Code rendering.

## Reproduce

```sh
npm ci
npm run benchmark:explorer -- --output benchmarks/explorer-results.json
```

Run a shorter check with fewer samples.

```sh
npm run benchmark:explorer -- --sizes 1000,10000 --warmup 3 --samples 7
```

The baseline is a standalone bundle captured from the uncommitted implementation before optimization on 2026-10-03, including its original source-identity index. It lives in [baselines/explorer-results-before.cjs](baselines/explorer-results-before.cjs). The extension package excludes this benchmark input. The current implementation is compiled from the working tree. The JSON report records SHA-256 hashes of both implementations, shared fixture code, and the benchmark script. Both the candidate and fixture tree are bundled directly from source. The benchmark aborts if those inputs change during compilation or measurement.

## Method

- Eight warmup snapshots followed by 31 measured snapshots per implementation and scenario.
- Both implementations receive identical inputs in the same process. Their execution order alternates on each snapshot.
- Both implementations use standalone CommonJS/ES2022 bundles built with esbuild; the candidate and fixture tree are rebuilt from source when the benchmark starts.
- The complete result maps are compared using `assert.deepStrictEqual` after every pair of calls, outside the timed regions.
- Fixtures have three retained runs, 100 tests per file, nested folders/suites, four generated cases per declaration, and legacy rows with missing title paths or columns.
- Each live snapshot has a new summary and test array, with 1% of active rows replaced by changed status, duration, and error-message values. Other rows retain their identities, as in `CompanionLiveRunTracker`.
- `cold-full` uses a fresh projector each time. `live-full` changes a full run. `live-narrow-rerun` changes a rerun containing 1% of the inventory while retaining older results for the remaining tests. `inventory-replaced` rebuilds all inventory nodes each time. `empty-history` has no retained runs.
- Timings include natural garbage collection. Medians and nearest-rank p95 values summarize the raw samples. Compare repeated runs on the same machine; CPU load, runtime, and path lengths affect absolute timings.

## Implementation

The projector searches runs for the same target, newest first. It builds an index only when a run is needed. Each index groups rows by normalized file and line. On lines with up to 16 rows, it compares columns and structured title segments directly. Larger generated declarations use a title index built on first lookup. Legacy matching is a fallback for older reports, missing columns and ambiguous exact matches. An ambiguous match leaves the older run eligible.

The projector caches matching row numbers and misses by sibling array and position, checking the node reference before reuse. Weak keys let discarded inventories be collected. Fresh snapshots supply the status, duration and message. Reordering tests, changing source identities or switching working directories rebuilds the run index. Removing a run drops its cache.

The traversal accumulates folder, file and suite totals in one pass. File-scoped discovery reports avoid unrelated inventory refreshes. The benchmark measures the work per projection and excludes refresh suppression.

Unit tests cover live updates, cancellation, history clearing, replacement and reordered nodes, run changes, relative paths, generated declarations and ambiguous matches. Extension tests check that file-scoped reports avoid refreshes while invalidation disables stale actions immediately.

## Effect of the file and line index

A CPU profile of fresh projectors attributed about 38% of samples to adding entries to the previous index and 17% to normalizing legacy titles. Grouping rows by file and line removes most string keys and defers legacy work until a query needs it.

A separate paired comparison used the same 30,000-test fixture and sampling method with the immediately preceding projector. Both versions produced identical maps across all 195 snapshots. With a fresh projector, the median fell by 83%. A single heap measurement after garbage collection showed about 25.1 MiB retained for the index and results before the change and 6.2 MiB afterward.

| 30,000 tests | Previous median (ms) | Updated median (ms) | Previous p95 (ms) | Updated p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| cold-full | 68.690 | 11.848 | 85.691 | 17.210 |
| live-full | 5.936 | 5.579 | 7.163 | 6.327 |
| live-narrow-rerun | 6.538 | 6.191 | 7.269 | 6.962 |
| inventory-replaced | 29.645 | 11.384 | 77.722 | 16.898 |

### Worker experiment

A persistent Node worker ran the same compiled TypeScript projector on three retained runs and returned the complete result map. Each of the three configurations used fresh projectors, three warmups and seven measured samples. Every map matched. Worker startup was excluded.

- Direct projection took 11.67 ms median.
- Posting the full inventory and runs occupied the calling thread for 91.92 ms median. The full round trip took 277.19 ms.
- Reusing inputs already held by the worker reduced the round trip to 50.73 ms.

Keep projection on the extension host for this workload. A worker would merit another experiment if real workspace traces reveal stalls and a compact, incremental data format can avoid copying complete object graphs.

## Comparison with the frozen historical baseline

Captured 2026-12-29 UTC on Apple M1, darwin/arm64, Node v26.8.1, esbuild 0.28.2. This table uses the original October 2026 baseline.

| Tests | Scenario | Before median (ms) | After median (ms) | Before p95 (ms) | After p95 (ms) | Speedup |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 | cold-full | 13.115 | 0.329 | 17.667 | 0.884 | 39.92× |
| 1,000 | live-full | 12.598 | 0.136 | 16.771 | 0.206 | 92.81× |
| 1,000 | live-narrow-rerun | 12.098 | 0.148 | 51.419 | 0.450 | 81.98× |
| 1,000 | inventory-replaced | 12.325 | 0.698 | 14.472 | 0.868 | 17.65× |
| 10,000 | cold-full | 142.017 | 3.804 | 170.467 | 8.652 | 37.34× |
| 10,000 | live-full | 147.004 | 1.688 | 154.794 | 5.300 | 87.11× |
| 10,000 | live-narrow-rerun | 121.068 | 1.438 | 129.707 | 5.708 | 84.18× |
| 10,000 | inventory-replaced | 145.231 | 3.697 | 157.915 | 8.904 | 39.29× |
| 30,000 | cold-full | 424.987 | 10.348 | 521.942 | 19.962 | 41.07× |
| 30,000 | live-full | 449.354 | 4.764 | 835.866 | 17.288 | 94.32× |
| 30,000 | live-narrow-rerun | 398.654 | 4.565 | 507.927 | 18.137 | 87.33× |
| 30,000 | inventory-replaced | 435.242 | 9.962 | 498.829 | 20.385 | 43.69× |

[Raw historical comparison](explorer-results.json) includes the environment, implementation hashes and every sample. The empty-history measurements are close to timer overhead.
