# Playwright CodeLens Runner

<p align="center">
  <img src="public/icon.png" width="128" alt="Playwright CodeLens Runner icon">
</p>

Browse every Playwright test in Test Explorer, or run, inspect, and open tests in UI mode from the editor line where each test is declared.

Playwright CodeLens Runner discovers Playwright configs in the workspace and runs tests through each project's Playwright CLI. It provides CodeLens actions, Test Explorer results, Inspector and UI sessions, config selection, and artifact tools without requiring another VS Code extension.

## Test Explorer

Open the **Playwright** Activity Bar icon to see **Browse Tests**, the native **Test Explorer**, **Run Settings**, and **Playwright Artifacts**. The **Config** dropdown in Browse Tests sits above the workspace folder. Select a config there, or use **Playwright: Select Test Explorer Config** in the Command Palette; the selected config's folders, files, nested suites, and tests appear directly under the workspace folder. The first config is selected initially, and your choice is remembered for the workspace. Choose **All configs** to browse every config grouped under its workspace root. If a selected config is removed, the explorer selects the first remaining config.

Tests load automatically across all Playwright configs and workspace roots, without opening their source files. Switching the explorer config uses the existing inventory and keeps run results and history. This browsing choice is separate from the **CLI Config** selection for editor actions; explorer Run actions use the config that owns the clicked test. Files show their filenames; folders follow paths relative to the workspace root. Folders and files share alphabetical order. Click a file, suite, or test to open its source; use its inline **Run** action to execute it.

Discovery uses Playwright itself, including custom test patterns and loop-generated cases. Project names, tags, and skipped status appear in tooltips. A test is marked skipped during discovery only when every reported project declares it skipped. All discovered projects are listed independently of the projects selected for execution. Configless projects are scanned when a Playwright Test dependency is declared or locally installed, or when a custom CLI is configured.

**Run** uses the companion CLI and shows results directly on tests in **Test Explorer**. Each generated case is listed separately, and Run selects the exact case. Inspector and Playwright UI actions use the active CLI config and selected CLI projects.

Saved edits, file creation/deletion, config changes, and configured fixture/data watch patterns refresh the inventory automatically. The previous tree remains visible while refreshing; outdated entries cannot run until discovery succeeds. Failures show **Retry Discovery** and **Discovery Details** under the workspace folder for the selected config, or under the affected config in **All configs**. Use the view's **Refresh** and **Collapse All** controls, or **Playwright: Open Test Explorer** from Command Palette. Navigation remains available on retained rows after discovery failures.

Search in **Browse Tests** matches test and parent suite titles and workspace-relative file paths. Combine terms with AND, use quoted phrases, `@tag`, `!text`, and `!@tag`; tags match complete names. The count shows matching / total tests for the selected config. Search uses the existing inventory after a short debounce, expands matching paths, and keeps recovery actions and run history available. Clearing the search restores normal browsing. Search text lasts for the window session and clears after a full reload. File and suite Run actions include their complete scope, including tests hidden by search.

**Run Settings** saves controls to the displayed workspace folder. With **All configs** in a multi-root workspace, choose the folder whose settings you want to edit; each run reads its own folder's settings. Changes apply to the next normal CodeLens/explorer run or failed rerun, including every rerun batch. Inspector keeps one worker, and Playwright UI and Flake Lab retain their mode settings.

| Control | Setting | Default |
| --- | --- | --- |
| Show browser | `companion.headed` | Off; uses configured behavior |
| Workers | `companion.workers` | `config`; also accepts positive integers and percentages such as `50%` |
| Open trace after failure | `companion.openTraceOnFailure` | Off |
| Update snapshots | `updateSnapshots` | `config`; explicit modes require Playwright 1.50+ |
| Advanced → Update method | `updateSourceMethod` | `config`; Patch, 3-way, and Overwrite require Playwright 1.50+ |
| Flake Lab → Workers | `flakeLab.workers` | `1`, independent of regular runs |

All settings use the `playwrightCodeLensRunner` namespace. Custom `runOptions` flags take precedence over quick controls and are indicated in the panel with a link to Settings. Invalid worker input is rejected inline. Unsupported snapshot choices stay disabled until the installed Playwright version is known.

Automatic trace opening requires managed result capture (`sidebar.runsEnabled`). When enabled, normal runs record `retain-on-failure` traces and open at most one existing trace recorded in that completed run, preferring failed tests, then flaky tests. Retry, project, repetition, and rerun-batch attachments are retained. Cancelled runs, restored history, and missing attachments do not open another globally discovered trace. Manual artifact actions remain available.

**Maintenance** provides **Refresh Tests** for the selected config (or the full inventory in All configs), **Install Browsers** using the chosen config's resolved CLI, directory, and environment, and **Discovery Details**. In All configs, the latter two ask for a target without changing the browsing selection. Configured setup runs through Playwright's normal lifecycle; manual global setup/teardown and setup reuse are deferred.

## CodeLens at a glance

```text
Run File · Playwright UI · CLI Config: playwright.config.ts · More…

Run Suite · Inspect Suite · Playwright UI · More…
test.describe('checkout', () => {

  Run Test · Inspect Test · Playwright UI · More…
  test('submits an order', async ({ page }) => {
```

The CodeLens workbench supports four layouts:

- `full` keeps the complete action sets. Files also show the resolved **CLI Config**, and generated tests show **Cases (N)…**.
- `compact` shows `Run · More…`; CLI config selection, Inspector/UI, and generated cases remain available inside **More…**.
- `companion-only` shows Run, Inspect, Playwright UI, and Flake Lab.
- `custom` uses separate `codeLens.fileActions`, `codeLens.suiteActions`, and `codeLens.testActions` arrays. The file-only `config` action and generated-test-only `cases` action are configurable too.

For example:

```json
{
  "playwrightCodeLensRunner.codeLens.layout": "custom",
  "playwrightCodeLensRunner.codeLens.fileActions": ["run", "config", "more"],
  "playwrightCodeLensRunner.codeLens.suiteActions": ["run", "inspect", "ui"],
  "playwrightCodeLensRunner.codeLens.testActions": ["run", "inspect", "cases", "more"]
}
```

Run actions in CodeLens, Test Explorer, the Command Palette, and editor menus all use the selected Playwright CLI config. Existing custom `companionRun` CodeLens entries remain aliases for `run`; including both produces one Run action.

CodeLens shows each test’s latest result from the selected config’s retained run history. When you cancel a run, unfinished tests show **Stopped** and completed tests keep their results. Rerunning one test keeps the results of untouched tests. Click a status to open the corresponding run output or jump to the recorded failure. Clearing history or reaching the history limit removes results whose runs are no longer retained.

Loop-generated tests remain one source declaration and appear as separate Test Explorer entries. A Run action selects one exact case. **Cases (N)…** lets you choose one exact case for Inspector or UI, combining the declaration line with file- and title-boundary-aware filtering.

| Action | Execution owner | Result location |
| --- | --- | --- |
| Run | Playwright CodeLens Runner | Test Explorer, live CodeLens status, and colored CLI output |
| Inspect | Playwright CodeLens Runner | Playwright Inspector and an integrated terminal |
| Playwright UI | Playwright CodeLens Runner | Playwright UI and an integrated terminal |

## Companion Runs, Flake Lab, and sidebar dashboard

**Run Companion Test (Normal CLI Run)** remains available through Command Palette (`playwrightCodeLensRunner.runCompanion`). It runs tests with target-scoped arguments without Flake Lab's repeating overhead.

**Flake Lab** is a companion CLI run for the current file, suite, test, or generated-case declaration. By default it uses `--repeat-each 10`, `--workers 1`, `--retries 1`, `--trace on`, and `--fail-on-flaky-tests`; the last flag requires Playwright Test 1.52 or later.

The **Test Explorer** shows running, passed, failed, flaky, and skipped icons on tests, with durations and aggregate status on their files, suites, and folders. A summary above the tree shows current progress or the last result. Hover a failed test for its error, or use **Show Test Run Output** to open its colored output. A narrow rerun preserves other tests’ results while their runs remain in history. Expand **Run History & Sessions** below the test inventory for retained summaries, totals, failures, and active UI/report sessions. Concurrent runs show completed and active counts (for example, `3/10 completed · 5 running`), while each finished test receives its result immediately without changing the status of tests that are still running. Flake Lab keeps one row per source test and aggregates its repetitions into live completed/running counts and final clean, flaky, failed, or skipped outcomes. The explorer toolbar provides **Stop**, **Rerun Failed**, and **Show Companion Output**. Its menu includes Flake Lab, Clear History, and Configure CLI Projects. Set `playwrightCodeLensRunner.sidebar.runsEnabled` to `false` to hide managed result decorations and history and launch companion runs, Flake Lab, or cached failed-test reruns directly in an integrated terminal instead. The test inventory remains available. Terminal-only runs use the generated Playwright arguments without the managed reporters or summary updates; the Artifacts view remains available.

Companion output shows an `npx playwright test` preview without VS Code's executable or the extension's internal reporters. To reuse the command, run it from the working directory for that config, which defaults to the config's folder. Playwright treats file filters as regular expressions, so the preview keeps escaped characters and line numbers.

Companion output links open reports, traces, and other CLI suggestions using that run's Playwright installation, working directory, and environment. Reports use the managed report session. Report, trace, and installation suggestions appear as `npm exec -- playwright` so terminal link handling does not intercept clicks in read-only output. Live step decorations share the 100 ms update batching, retain completed timings, and clear stale lines after edits. Disabling `playwrightCodeLensRunner.executionDecorations.enabled` before a run prevents step event collection.

Use **Update Snapshots** in **More…** or the Test Explorer context menu to update snapshots for the selected scope. Normal companion Run actions default to `playwrightCodeLensRunner.updateSnapshots: "config"`, preserving your Playwright configuration. Choose `none` to prevent updates, or `all`, `changed`, or `missing` for an explicit override (Playwright 1.50+). Older versions support configured snapshot modes and the one-off Update Snapshots action, which uses your installed Playwright CLI's default update mode.

Live reporter events are processed in order and published to CodeLens and the sidebar in batches of up to 100 ms. Run start and final results publish immediately. Concurrent runs keep their launch order, and clearing history retains active runs and their cancellation controls. The history-size setting limits completed runs.

The companion’s **More…** menu also provides changed and last-failed Playwright UI launches, discovered-tag actions, UI profiles, and Artifact Center. **Open Changed Tests in Playwright UI** uses `--only-changed` for uncommitted changes by default or a supplied Git ref; **Open Last Failed Tests in Playwright UI** uses Playwright’s persisted last-run data. These are target-scoped: they preserve the resolved config and selected companion projects without adding the current test title filter.

Tag actions use discovered `@tags` and structured `--grep @tag` arguments for UI, Inspector, and copied terminal commands. The extension keeps one global UI/Inspector terminal: launching any new interactive action cancels the current Playwright UI or Inspector session before starting the requested target or profile.

### Artifacts and remote UI

**Run Test**, **Run Suite**, and **Run File** use the reporters configured in the selected Playwright config. With `reporter: 'html'`, Playwright normally writes `playwright-report/index.html`. To keep terminal output and choose a custom HTML folder, set `reporter: [['list'], ['html', { outputFolder: 'reports/html' }]]`. Managed runs suppress automatic browser opening so the run can finish. Use **Playwright: Open Latest Playwright Report** to view the result. For a custom folder, include it in `playwrightCodeLensRunner.artifacts.scanDirectories`.

The **Playwright Artifacts** view scans only configured target directories and the local `playwright-report`, `blob-report`, and `test-results` roots by default. It ranks HTML reports, report ZIPs, traces, blob-report ZIPs, and test-result attachments newest-first. Open or reveal artifacts from the view, merge blob reports with `playwright merge-reports --reporter html`, and reopen the generated report.

Configs sharing artifact roots share one scan. Opening a shared report or trace asks which CLI config to use. Each history row’s **View CLI Output** opens that run’s retained output tail (up to 24,000 characters) in a read-only terminal. Live output follows the project’s terminal reporter. Use `list` for one stable line per completed test with Playwright’s colors, assertion diffs, and highlighted code frames. Concurrent runs have separate output terminals; reopening a terminal resumes that run’s output. **Show Companion Output** opens the latest run. `companion.showCliOutput` controls automatic opening (`on-run`, `on-failure`, or `never`); closing the output terminal does not cancel the run—use **Stop** in Test Explorer.

Remote UI profiles add `--ui-host` and `--ui-port` safely as CLI arguments:

```json
{
  "playwrightCodeLensRunner.ui.profiles": [
    { "name": "Codespaces", "host": "0.0.0.0", "port": 8080 }
  ],
  "playwrightCodeLensRunner.ui.defaultProfile": "Codespaces"
}
```

Non-loopback profiles display a network-exposure warning before launch. The extension focuses Test Explorer after run actions by default; set `playwrightCodeLensRunner.sidebar.autoFocus` to `false` to opt out. View placement remains entirely under VS Code and user control.

Run and result capture use the companion CLI and this extension's Test Explorer. Inspector and UI remain standalone CLI sessions.

## Why use it

- Run a file, suite, or test without leaving the editor.
- Open an exact suite or test in Playwright Inspector or Playwright UI.
- Discover nested suites, top-level tests, duplicate titles, and data-driven cases through Playwright itself.
- Collapse loop-generated cases at one source declaration into one CodeLens group.
- Select one exact generated case for Run, Inspector, or Playwright UI.
- Work across multiple configs, workspace roots, cross-root `testDir` ownership, and nested monorepo packages.
- Show discovery failures in the editor with Details, Retry, and CLI-config recovery actions.
- Resolve overlapping CLI config ownership without interrupting CodeLens calculation, remember explicit choices per file, and display the active CLI config in the file lens.
- Preserve config, working directory, environment, extra options, and paths containing spaces.
- Choose CLI projects for companion Run, Flake Lab, Inspector, and Playwright UI per config.

## Requirements

- VS Code 1.125 or newer on the extension host
- Node.js 22.13 or newer for contributors; Node.js 24 LTS is recommended. The extension host runtime itself is provided by VS Code.
- `@playwright/test` 1.38 or newer in the workspace or a parent package root
- A trusted workspace, because Playwright discovery and CLI tools execute workspace configuration and test code

## Getting started

1. Install **Playwright CodeLens Runner**.
2. Open a trusted workspace containing a Playwright config or test file.
3. Open **Playwright → Test Explorer** to browse tests and click **Run** beside a file, suite, or test.
4. Use **Playwright: Configure CLI Projects** to select projects for companion CLI workflows.
5. Open a test file to use its CodeLens actions directly in the editor.

Conventional `playwright*.config.{js,cjs,mjs,ts,cts,mts}` files are discovered automatically, including variants such as `playwright.no-db.config.ts` and `playwright.pdf.config.ts`. For any other filename, list it explicitly in `playwrightCodeLensRunner.configFiles`. Custom test patterns, configless workspaces, multi-root workspaces, and nested monorepos are also supported.

Companion discovery, Inspector, and UI use cwd-relative paths when possible, otherwise absolute paths, then forward-slash-normalize and regex-escape Playwright's positional file filter. This keeps every CLI action reliable for filenames containing spaces or regular-expression metacharacters and for Windows-style paths.

Suite and test Inspector/UI actions combine that file filter with the declaration's source line and an exact title-path filter. The line scope distinguishes title paths that Playwright flattens to the same text, while the title filter accepts project prefixes, nested-file paths, separators, and inherited tags.

## Inspector browser

The top-level `playwrightCodeLensRunner.browser` supplies the default for companion modes. Each mode's explicit browser setting overrides only that mode, including `config` to preserve config projects instead of the top-level override. An unset mode setting inherits the top-level default.

Inspector follows the Playwright config and configured CLI projects by default. To force one browser only for **Inspect Test/Suite**, set:

```json
{
  "playwrightCodeLensRunner.inspector.browser": "firefox"
}
```

Available values are `config`, `chromium`, `firefox`, and `webkit`.

- `config` preserves Playwright config behavior and **Configure CLI Projects** selections.
- With named config projects, a forced browser selects the same-named project.
- When no projects are defined, the extension uses Playwright's `--browser` option.
- If projects use custom names, keep `config` and select them through **Configure CLI Projects**.

This setting affects Inspector only. It does not change Playwright UI.

## Project ownership

Playwright CodeLens Runner discovers and selects configs for its CLI runs. Configure `playwrightCodeLensRunner.configFiles` to restrict discovery, or use the **CLI Config** CodeLens to choose and remember an owner for a file when configs overlap.

**Configure CLI Projects** stores a project selection for companion CLI workflows for each config.

With `codeLens.fastStaticDiscovery` enabled (the default), CodeLens renders source-based actions before CLI ownership discovery finishes. Parsed declarations are cached by document version. Background CLI discovery supplies the verified config, projects, and generated cases; unsaved edits keep their current source positions. Disable this setting to wait for CLI verification before rendering actions.

Static discovery recognizes aliases imported from `@playwright/test` or local fixture modules, namespace imports, and extended or merged fixtures. Imported Jest declarations are excluded. Files without a Playwright config or recognized imports require `codeLens.allowUnverifiedTests: true` for provisional unbound `test`/`it`/`describe` wrappers; companion execution still verifies CLI ownership.

Run, Flake Lab, Inspector, and scoped Playwright UI actions save the selected test document before verifying its declaration and launching. Failed-test reruns save their selected test files. If saving fails, the selection disappears, or the source changes during preparation, the action stops with a message to retry the current selection.

The **CLI Config** file lens can start with a provisional target. Background discovery resolves ownership noninteractively: it revalidates a remembered choice, otherwise selects a deterministic config whose Playwright discovery owns the file. Use **Select CLI Config for File** to choose another overlapping config and remember it for that file. Configs may own sibling directories or tests in another workspace root; they do not need to be ancestors of the test file.

After a short debounce, saving or externally editing one known `.spec.*` or `.test.*` file refreshes just that file in each affected config’s Test Explorer inventory. CodeLens shares the result. Changes to watched helpers, multiple files, or configs trigger a full list for each affected config. Discovery also falls back to a full list if the file report is incomplete or inconsistent with the inventory. Known owners include sibling and cross-root configs. File changes retain the CLI version and explicit Retry checks it again. File discovery retains open documents and up to 128 inactive entries per target.

For imported fixtures, helpers, or generated-case data, set narrow workspace-relative `discovery.watchPatterns`, for example `["tests/fixtures/**/*.ts", "test-data/**/*.json"]`. Matching saves and external creates, changes, or deletes invalidate discovery and rebuild all config inventories after the debounce, retaining CLI version metadata. Patterns default to `[]` so large repositories control this extra work.

Failed reruns preserve each verified source location and exact title. Ordinary declarations share one CLI scope; generated declarations use separate scopes within one managed run to keep each declaration's case filters local. Indistinguishable generated cases display a message explaining how to narrow the test source. With managed runs disabled, each scope opens a separate terminal. CLI terminals launch through a bundled argv relay; copied commands on Windows use PowerShell syntax.

## Commands

Open the Command Palette and search for **Playwright**:

- **Refresh Tests**
- **Configure CLI Projects**
- **Run Test**
- **Run All Tests in File**
- **Run Test with Playwright Inspector**
- **Open in Playwright UI**
- **More Playwright Actions…** / **Pick an Exact Generated Case**
- **Show Playwright Discovery Details** / **Retry Playwright Discovery**
- **Select CLI Config for Current File** — run this from Command Palette (`Cmd+Shift+P`) to choose and remember the companion CLI config for the active file
- **Run Flake Lab** / **Rerun Failed Companion Tests**
- **Open Changed Tests in Playwright UI** / **Open Last Failed Tests in Playwright UI**
- **Tag Actions…** / **Open Playwright UI Profile…**
- **Open Playwright Run History** / **Open Playwright Artifact Center**
- **Open Latest Playwright Report** / **Open Latest Playwright Trace** / **Merge Playwright Blob Reports**
- **Show HTML Report** / **Show Trace**
- **Record New Test (Codegen)**

Refresh, config selection, project selection, report, trace, codegen, Inspector, UI, and test runs use this extension's Playwright CLI integration.

Discovery Details and Retry preserve file scope only when the active document matches `playwrightCodeLensRunner.codeLens.pattern`; otherwise they ask for a CLI config. Diagnostics include scope, config, working directory, CLI version, projects, duration, and a shell-quoted command preview; sensitive option values and configured environment values are redacted.

## Settings

All commands and settings live in the `playwrightCodeLensRunner.*` namespace. Version 3.3 continues the clean break from earlier `playwrightrunner.*` and `playwrightCliRunner.*` identifiers: they are no longer read, aliased, or migrated. Update any workspace configuration to the namespace below.

| Setting | Purpose | Default |
| --- | --- | --- |
| `playwrightCodeLensRunner.configFiles` | Explicit discovery/CLI config paths; empty discovers conventional `playwright*.config.*` files | `[]` |
| `playwrightCodeLensRunner.discovery.watchPatterns` | Additional imported helper, fixture, or data globs that rebuild inventories | `[]` |
| `playwrightCodeLensRunner.codeLens.allowUnverifiedTests` | Provisional unbound wrappers without config/import evidence | `false` |
| `playwrightCodeLensRunner.cli.executable` | Explicit CLI executable such as `npx`, `pnpm`, or a local binary | automatic |
| `playwrightCodeLensRunner.cli.arguments` | Arguments inserted before the Playwright subcommand | `[]` |
| `playwrightCodeLensRunner.workingDirectory` | Companion CLI working directory | config directory |
| `playwrightCodeLensRunner.runOptions` | Extra Run, Flake Lab, Inspector, and Playwright UI options | `[]` |
| `playwrightCodeLensRunner.inspector.browser` | Inspector browser/project override | `config` |
| `playwrightCodeLensRunner.browser` | Default browser for companion modes | `config` |
| `playwrightCodeLensRunner.companion.browser` | Companion Run browser override; explicit `config` opts out of the default | inherits `browser` |
| `playwrightCodeLensRunner.flakeLab.browser` | Flake Lab browser override; explicit `config` opts out of the default | inherits `browser` |
| `playwrightCodeLensRunner.environment` | Environment for discovery and CLI processes | `{}` |
| `playwrightCodeLensRunner.flakeLab.repeatEach` | Repetitions for companion Flake Lab runs | `10` |
| `playwrightCodeLensRunner.flakeLab.workers` | Workers for companion Flake Lab runs | `1` |
| `playwrightCodeLensRunner.flakeLab.retries` | Flake Lab retry count (`0`–`5`) | `1` |
| `playwrightCodeLensRunner.flakeLab.trace` | Trace mode for Flake Lab | `on` |
| `playwrightCodeLensRunner.flakeLab.failOnFlakyTests` | Fail a Flake Lab run when a retry recovers | `true` |
| `playwrightCodeLensRunner.ui.profiles` | Named remote UI host/port profiles | `[]` |
| `playwrightCodeLensRunner.ui.defaultProfile` | Profile used for normal UI actions | empty |
| `playwrightCodeLensRunner.sidebar.autoFocus` | Focus the action owner’s view | `true` |
| `playwrightCodeLensRunner.sidebar.runsEnabled` | Show live results and history in Test Explorer; disable for terminal-only execution | `true` |
| `playwrightCodeLensRunner.artifacts.scanDirectories` | Local artifact roots per target | `playwright-report`, `blob-report`, `test-results` |
| `playwrightCodeLensRunner.codeLens.enabled` | Enable editor actions | `true` |
| `playwrightCodeLensRunner.codeLens.pattern` | Files receiving CodeLens actions | `**/*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}` |
| `playwrightCodeLensRunner.codeLens.layout` | `full`, `compact`, `companion-only`, or `custom` CodeLens layout | `full` |
| `playwrightCodeLensRunner.codeLens.fileActions` | Custom file actions: `run`, `ui`, `config`, `more` | `run`, `ui`, `config` |
| `playwrightCodeLensRunner.codeLens.suiteActions` | Custom actions for suite lenses | `run`, `inspect`, `ui` |
| `playwrightCodeLensRunner.codeLens.testActions` | Custom test actions, including generated-only `cases` | `run`, `inspect`, `ui`, `cases` |

Paths and environment values support `${workspaceFolder}`, `${packageRoot}`, and `${configDir}`. CLI options apply to companion Run, Flake Lab, Inspector, and Playwright UI.

## Marketplace identity

The marketplace identity is `rungruch.playwright-codelens-runner`. If an earlier development VSIX is installed under `rungruch.playwright-cli-test-runner`, uninstall it before installing this package.

## Development

Contributors need Node.js 22.13 or newer (Node.js 24 LTS recommended).

```sh
npm ci
npm run test:fixture
npm run typecheck      # TypeScript 7
npm run typecheck:ts6  # TypeScript 6 parity (temporary)
npm run lint           # ESLint, zero warnings allowed
npm run check:unused   # Knip
npm run test:reporter  # Reporter compatibility and exact file scope on both Playwright fixtures
npm run test:ui        # Real VS Code UI smoke tests (after test:fixture)
npm run benchmark:core # Measure run tracking, verification, failed reruns and Explorer search
npm run benchmark:explorer # Compare live result projection against its frozen baseline
npm test
npm run package
npm run vsix
```

The UI smoke suite launches VS Code 1.125.1 with a fresh temporary workspace and user profile for each test. It covers CodeLens execution and visible results, report links in read-only output, discovery diagnostics and repair, live step decorations, and the snapshot update menu. Run `xvfb-run -a npm run test:ui` on headless Linux. CI runs this suite on Linux; failures retain screenshots, Playwright traces, and VS Code logs in `.vscode-test/ui-results`, with an HTML report in `.vscode-test/ui-report`.

### GitHub releases

Push a `v`-prefixed tag matching the `package.json` version (for example, `v4.0.0`). The release workflow runs the test suite, builds the VSIX, and attaches it to a GitHub Release with generated release notes.

The core benchmark is separate from unit-test gates. It measures reporter planning, all test-status lookups (including index construction), final-report reconciliation, and construction and verification of generated cases sharing one source declaration. It also measures failed-test selection in one file and Explorer search across inventories of up to 30,000 tests. Each median uses three warmups and seven measured runs. Compare results on the same machine; real workspace discovery also depends on Playwright and test configuration.

The [Test Explorer benchmark](benchmarks/explorer-results.md) compares the current result projector against a frozen copy of its previous implementation, with 1,000, 10,000, and 30,000 tests. It measures cold projection, changing live snapshots, narrow reruns, replacement inventories, and empty history. Every snapshot's complete result map must match the baseline. To capture medians, p95 timings, raw samples, and machine details, run `npm run benchmark:explorer -- --output benchmarks/explorer-results.json`.

### TypeScript 7 and TypeScript 6 side by side

[TypeScript 7 does not yet expose the compiler API](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) that tools such as typescript-eslint require. The repository therefore follows Microsoft's documented side-by-side arrangement: native TypeScript 7 is the primary compiler for builds and type-checking, while TypeScript 6 is available only for tooling compatibility.

```json
{
  "devDependencies": {
    "@typescript/native": "npm:typescript@^7.0.2",
    "typescript": "npm:@typescript/typescript6@^6.0.2"
  }
}
```

`npm run typecheck` resolves `tsc` from TypeScript 7. `npm run typecheck:ts6` runs `tsc6` from the compatibility package as a temporary parity gate. TypeScript 6 can be removed once typescript-eslint supports native TypeScript 7.

### Test matrix

Extension-host tests run against browserless Playwright fixtures without installing another VS Code extension:

| Suite | Host | Fixture |
| --- | --- | --- |
| Full basic fixture | Earliest tested VS Code 1.125 patch (`1.125.1`) | `fixtures/basic` (Playwright `1.62.1`) |
| Full basic fixture | Current stable VS Code `1.132.0` | `fixtures/basic` (Playwright `1.62.1`) |
| Playwright compatibility smoke | Earliest tested VS Code 1.125 patch (`1.125.1`) | `fixtures/pw138` (Playwright `1.38.0`) |
| Multi-root ownership and discovery | Earliest tested VS Code 1.125 patch (`1.125.1`) | `fixtures/multipkg` with overlapping, sibling-`testDir`, and cross-root configs (Playwright `1.62.1`) |

Playwright `1.38.0` remains the supported minimum despite newer maintained fixtures.

### Intentional dependency pins

`npx --package npm-check-updates ncu` is rerun after upgrades. The following pins are deliberate rather than stale:

- `@types/node` stays on 22 so declarations match the VS Code extension host runtime, not the latest major (26).
- `@types/vscode` matches the declared engine floor (`1.125.0`).
- `typescript` aliases TypeScript 6 solely for the compiler API; `@typescript/native` aliases TypeScript 7 for `tsc`.
- `fixtures/pw138` keeps `@playwright/test` pinned to `1.38.0` to exercise the compatibility floor.

## Thanks

This project began as a fork of [sakamoto66/vscode-playwright-test-runner](https://github.com/sakamoto66/vscode-playwright-test-runner). Thank you to Sakamoto and the original project's contributors for the foundation that made this rework possible.

## License

[MIT](LICENSE)
