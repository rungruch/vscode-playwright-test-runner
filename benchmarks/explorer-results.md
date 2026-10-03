# Test Explorer result projection benchmark

This benchmark measures the synchronous work that maps companion run snapshots onto Test Explorer test, suite, file, and folder decorations. It excludes Playwright CLI execution, filesystem discovery, fixture construction, and VS Code rendering; the timings are not end-to-end test-run times.

## Reproduce

```sh
npm ci
npm run benchmark:explorer -- --output benchmarks/explorer-results.json
```

For a quicker local check:

```sh
npm run benchmark:explorer -- --sizes 1000,10000 --warmup 3 --samples 7
```

The baseline is a standalone bundle captured from the uncommitted implementation before optimization on 2026-10-03, including its original source-identity index. It lives in [baselines/explorer-results-before.cjs](baselines/explorer-results-before.cjs); it is benchmark input and is excluded from the extension package. The current implementation is compiled from the working tree. The JSON report records SHA-256 hashes of both implementations, shared fixture code, and the benchmark script. Both the candidate and fixture tree are bundled directly from source; the benchmark aborts if those inputs change during compilation or measurement.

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

The live explorer keeps one result projector. It indexes only runs needed to resolve the inventory, caches source matches while test identities and ordering remain stable, and reads status/duration/message from each fresh snapshot. Source changes, reordered or resized plans, and changed working directories rebuild the relevant index. Replacement inventory nodes are matched anew. Cache entries are bounded by retained run IDs; inventory-node matches use weak references.

Folder, file, and suite totals are accumulated in one pass. File-scoped discovery reports no longer trigger an unrelated full inventory refresh. The benchmark measures result projection; it does not include savings from suppressing those refresh notifications.

Unit coverage checks status updates, cancellation, history clearing, reordered/expanded/reduced plans, changed source fields and working directories, replacement inventory nodes, legacy ambiguity, and fallback to older runs. Extension coverage checks that file-scoped reports avoid refresh notifications while invalidation still immediately disables stale actions.

## Recorded results

Captured 2026-10-03 on Apple M1, darwin/arm64, Node v26.8.1, esbuild 0.28.2. These compare the frozen baseline with the current code, including shared source-index improvements added after 4.5.0.

| Tests | Scenario | Before median (ms) | After median (ms) | Before p95 (ms) | After p95 (ms) | Speedup |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 | cold-full | 12.232 | 1.886 | 13.840 | 2.326 | 6.48× |
| 1,000 | live-full | 12.086 | 0.157 | 13.352 | 0.216 | 76.94× |
| 1,000 | live-narrow-rerun | 11.338 | 0.157 | 11.993 | 0.425 | 72.10× |
| 1,000 | inventory-replaced | 12.216 | 0.666 | 14.524 | 0.982 | 18.35× |
| 10,000 | cold-full | 143.644 | 25.634 | 155.839 | 36.139 | 5.60× |
| 10,000 | live-full | 145.247 | 1.782 | 199.184 | 3.941 | 81.52× |
| 10,000 | live-narrow-rerun | 128.896 | 1.930 | 149.839 | 4.075 | 66.78× |
| 10,000 | inventory-replaced | 145.774 | 9.490 | 176.047 | 16.081 | 15.36× |
| 30,000 | cold-full | 421.975 | 76.382 | 508.973 | 101.814 | 5.52× |
| 30,000 | live-full | 425.142 | 4.774 | 508.617 | 11.082 | 89.05× |
| 30,000 | live-narrow-rerun | 373.329 | 5.706 | 429.747 | 10.236 | 65.43× |
| 30,000 | inventory-replaced | 434.298 | 29.313 | 601.236 | 52.170 | 14.82× |

Empty-history timings are included in the raw report; their very small candidate times are dominated by timer overhead.

See [explorer-results.json](explorer-results.json) for the captured environment, implementation hashes, and every raw sample.
