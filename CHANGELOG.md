# Change Log

## 5.0.3 - 2026-12-30

- Show **Stopped** in CodeLens after cancelling a companion run.
- Honor the reporters in your Playwright config so **Run Test** generates HTML reports when configured.
- Show an `npx playwright test` preview in companion output and hide VS Code and internal reporter paths.
- Update runtime and development dependencies.

## 5.0.2 - 2026-12-30

- Refresh Test Explorer when a watcher reports a newly created directory without reporting the test files inside it.
- Check normalized Windows paths in custom CLI arguments and verify that live updates publish distinct test states across different process timings.

## 5.0.1 - 2026-12-30

- Share discovery between Test Explorer and CodeLens when saving a single known test file. Rebuild affected inventories when watched helpers change.
- Keep each test’s latest retained CodeLens result and link to its original output after a partial rerun.
- Reduce redundant work during live runs and editing by reusing config ownership and package lookups and updating only affected decorations.
- Read discovery reports from isolated temporary files so config logs cannot interfere with JSON parsing. Support CLI wrappers that only write to stdout.
- Resolve relative test, diagnostic, and trace paths against the correct project and run directories.

## 5.0.0 - 2026-12-30

- Add **Browse Tests** with a remembered config selection and search by title, path, phrase, or tag across workspace roots.
- Add per-folder **Run Settings** for headed runs, workers, snapshot updates, and opening traces on failure. Respect custom CLI overrides and open traces from the originating run.
- Keep file actions scoped to the exact test file and reject stale Explorer selections before running or updating snapshots.
- Correct discovery of tags and skipped tests across Playwright projects.
- Speed up initial Explorer results, search, generated-case verification, and failed reruns by sharing discovery and indexing work.

## 4.9.0 - 2026-10-03

- Remove the required Playwright Test for VS Code extension, its alternate Run backend, Microsoft Testing links, and delegated Debug actions. Run, Inspector, UI, and config selection continue through the companion Playwright CLI.

## 4.8.0 - 2026-10-03

- Add real VS Code UI smoke coverage for CodeLens runs, report links, Problems diagnostics, live execution decorations, and snapshot updates, with Linux CI and failure artifacts.
- Preserve structured discovery errors in Problems when no tests can load, and prefer the reported error over unrelated CLI warnings.
- Render managed CLI suggestions as `npm exec -- playwright` so Microsoft's terminal link provider does not intercept clicks in read-only output.
- Route Companion output links through the originating run's CLI, working directory, and environment, and reuse the managed HTML report session.
- Preserve configured snapshot behavior by default and pass explicit `all`, `changed`, `missing`, and `none` overrides correctly.
- Decode step events, batch editor updates at 100 ms, isolate concurrent runs, and prevent stale decorations from returning after edits. Disable step reporting for runs started with execution decorations turned off.

## 4.7.0 - 2026-10-03

- Introduce **In-Editor Step Execution Decorations**: Live visual feedback during test execution directly inside the active editor — highlighting running steps with `— ⌛waiting…` and rendering completed step durations (`— 42ms`, `— 42ms (ran 2×)`). Automatically syncs across editor tabs and clears on document edit or test completion. Configurable via `playwrightCodeLensRunner.executionDecorations.enabled`.
- Add **Playwright & Browser Installation Actions**: Easily install browser binaries (`Chromium`, `Firefox`, `WebKit`, and Linux OS dependencies) via an interactive QuickPick matching the workspace's detected package manager (`npm`, `pnpm`, `yarn`, `bun`).
- Add automatic **Missing Browser Detection**: Detects `browserType.launch: Executable doesn't exist` during test runs and immediately prompts developers with a one-click **Install Browsers** action.
- Add **Snapshot Updating Mode**: Easily update visual comparison screenshots and modern Aria snapshots via `--update-snapshots` directly from the CodeLens "More..." menu, Test Explorer context menu, and a dedicated workspace setting (`playwrightCodeLensRunner.updateSnapshots`).

## 4.6.0 - 2026-10-03

- Introduce an interactive **Terminal Link Provider** detecting Playwright CLI suggestions (`show-report`, `show-trace`, `install`, `test`) across npm, pnpm, yarn, and bun terminal outputs, allowing developers to execute them with a single click.
- Add real-time **Problems Panel Diagnostics** for Playwright test and configuration discovery errors. Syntax errors, missing imports, and configuration failures are pinpointed with accurate file, line, and column squigglies in the editor and listed in the VS Code Problems panel, clearing automatically upon file edit or successful discovery.
- Expand Playwright package detection to support **Component Testing** packages (`@playwright/experimental-ct-react`, `@playwright/experimental-ct-react17`, `@playwright/experimental-ct-vue`, `@playwright/experimental-ct-vue2`, `@playwright/experimental-ct-solid`, `@playwright/experimental-ct-svelte`).
- Add native **Yarn PnP** (`.pnp.cjs` / `.pnp.loader.mjs`) environment support by detecting ancestor PnP manifests and configuring required Node options automatically.

## 4.5.0 - 2026-10-03

- Introduce the **Playwright Test Explorer** tree view in the Playwright Activity Bar container, organizing tests across all configs, workspace-relative folders, test files, and nested suites without needing to open source documents.
- Group Test Explorer by workspace and config to browse multi-root workspaces and nested monorepos with distinct config scopes.
- Provide inline **Run** and **Debug** actions for files, suites, and tests in Test Explorer. Run follows `run.backend` and defaults to companion CLI, whose results decorate the explorer. Official Run and Debug delegate to Microsoft Playwright Testing and show results in VS Code Testing.
- List loop-generated and data-driven cases individually, show project names and tags in tooltips, and mark skipped tests with icons and descriptions. Companion Run selects the exact case; official **Run Declaration** and **Debug Declaration** target cases at the shared source declaration using Microsoft's configured projects and config selection.
- Retain the existing inventory tree during refreshes and discovery failures, disable outdated Run/Debug actions, and provide **Retry Discovery** and **Discovery Details** rows and config context-menu actions.
- Merge the separate **Playwright Runs** view into Test Explorer's collapsible **Run History & Sessions** group, retaining active and previous companion runs, interactive and report sessions, and failure navigation.
- Render companion CLI output in colored, read-only terminals powered by a pseudoterminal (PTY), preserving ANSI colors, assertion diffs, and code frames from Playwright's `list` reporter without overwriting completed lines.
- Buffer output until terminal connection, isolate concurrent runs in dedicated terminals, and add inline **Show Test Run Output** on individual test nodes with retained companion results.
- Project live test, suite, file, and folder results using reused source indexes, weakly cached test matches, single-pass tree rollups, and retained results for tests untouched by a narrow rerun. Rebuild source matching when test identities, plan order, or working directories change, and avoid full inventory refresh notifications for file-scoped discovery reports.
- Add `npm run benchmark:explorer` to measure and verify result projection against a frozen baseline across 1,000, 10,000, and 30,000 tests.
- Watch reported project test directories outside `rootDir`, detect eligible configless Test projects from package declarations or local installations before CLI discovery, and coalesce inventory refreshes while reusing CLI versions on file-triggered refreshes.
- Watch test directories reported by failed discovery, so repairing a custom-named test can automatically refresh Test Explorer without a manual retry; retain previously known directories when a failed report is incomplete.

## 4.2.0 - 2026-10-02

- Merge normal Run CodeLens actions into one configurable action. New resource-scoped `run.backend` defaults to `companion`; choose `official` for Microsoft Testing. Command Palette Run, editor Run File, and More… follow the same setting; Debug remains Microsoft-owned.
- Treat legacy custom `companionRun` CodeLens actions as `run` aliases and remove duplicate Run actions. Explicit companion commands remain available.

## 4.1.0 - 2026-10-02

- Keep Inspector, Companion Run, and Flake Lab browser overrides independent; an explicit `config` override opts out of the top-level default. Stop reading legacy browser settings.
- Rerun failures with verified file, line, column, and title scopes. Batch ordinary declarations together and execute generated declaration scopes separately within one managed history entry. Detect generated cases that the CLI cannot distinguish safely.
- Complete process-tree cancellation after the parent exits, and handle Windows package-manager shims with cross-spawn.
- Launch Inspector, UI, report, trace, and codegen terminals through a bundled argv relay, independent of the user's terminal shell. Copied Windows commands use PowerShell syntax.
- Collapse generated declarations in one pass and include this workload in `benchmark:core`.
- Scan shared artifact roots once, retain all config owners, coalesce concurrent refreshes, and prevent stale scans from replacing newer results.
- Add opt-in `discovery.watchPatterns` for imported fixtures, helpers, and case data, including create/change/delete refreshes.
- Recognize Playwright and local fixture aliases, namespace imports, extended/merged fixtures, and CommonJS bindings. Avoid provisional actions for unrelated frameworks; custom unbound wrappers can opt in.
- Open each historical run's retained CLI output in its own read-only document, including restored history.
- Add regression tests and Linux, macOS, and Windows validation jobs.

## 4.0.0 - 2026-09-05

- Rerun remaining failures when earlier failures were deleted or renamed, without widening an empty rerun to the original scope.
- Preserve failed attempts when cancellation or process termination stops retries, and verify unambiguous generated declarations when CLI columns are missing.
- Render cached source CodeLens actions before CLI discovery completes; verify saved selections before companion execution and preserve generated-case scope.
- Refresh changed/visible files while retaining CLI versions, coalesce target scans, prioritize file discovery, reject obsolete work, and bound inactive file caches.
- Index test identities and report reconciliation, preserve structured title boundaries, and correct exhausted retries and unexpected passes.
- Batch live updates at 100 ms with immediate final results, stable sidebar identities, run-specific cancellation/reruns, and serialized concurrent-run history.
- Preserve Unicode reporter text across output chunks and add a repeatable core performance benchmark.

- Replace line-output status inference with structured Playwright lifecycle events for managed Companion and Flake Lab runs.
- Track every concurrent worker accurately, update completed results immediately, and show exact completed/running counts without prematurely marking active tests as passed.
- Aggregate parallel Flake Lab repetitions per source test with live pass, failure, skip, retry, and flaky counts.

## 3.4.0 - 2026-09-04

- **Flake Lab & Companion Run Sidebar UI/UX**:
  - Live progress display during runs: renders real-time progress counters (e.g. `running [3/10] · 1.5s` and iteration indicators `(run 3/10)` for Flake Lab).
  - Repetition indicator badges on Flake Lab run headers (e.g. `Latest Flake Lab (10x)`).
  - Clean distinction between clean passes, flaky runs (`flaky · 8/10 passed (2 failed)`), failures, and cancellations.
  - Semantic `vscode.ThemeColor` icons (`testing.iconPassed`, `testing.iconFailed`, `testing.iconQueued` for flaky, `testing.iconSkipped` for cancelled).
  - Rich Markdown tooltips with status badges, repetition breakdowns, duration, config, projects, and failure previews.
- **Accurate Status Tracking & Flake Detection**:
  - Overhauled JSON report aggregation to group multiple repetitions of the same test definition (`repeatEach`), detecting flakes across runs and preserving pass/fail counts and error messages.
  - Parse top-level Playwright `stats` and direct `flaky` test statuses.
  - Synchronize flaky status to CodeLens (`$(warning) Flaky`).
  - Refined title matching and scope discovery to eliminate phantom `skipped` tests and cross-suite naming collisions.
- **High-Performance Static AST Discovery**:
  - Instant in-memory static AST test parsing (< 3ms per file) powered by `@babel/parser` supporting TypeScript, JSX, decorators, and modern syntax, backed by background CLI reconciliation.
  - Built-in syntax error recovery and resilient regex fallback parser keep CodeLenses completely stable without jumping or disappearing while editing.
  - Added `playwrightCodeLensRunner.codeLens.fastStaticDiscovery` configuration setting.
- **CodeLens Live Execution Feedback & Outcome Badges**:
  - Real-time running spinner (`$(sync~spin) Running…`) rendered directly in the CodeLens line when a companion run is active.
  - Inline outcome badges (`$(pass) Passed (140ms)` or `$(error) Failed (view failure)`) on completion. Clicking a failed badge navigates directly to the exact failure line in the file.
  - Added `playwrightCodeLensRunner.codeLens.showLastRunStatus` and `playwrightCodeLensRunner.codeLens.showRunningStatus` settings.
- **Gutter Deduplication & Visual Density Controls**:
  - Added `codeLens.layout: "companion-only"` to hide redundant native Run/Debug actions and promote companion workflows (`Run Companion`, `Inspect`, `Playwright UI`, `Flake Lab`).
  - Added `playwrightCodeLensRunner.codeLens.density: "standard" | "short" | "icon-only"` setting to optimize editor vertical footprint.
  - Contributed `companionRun` and `flake` to configurable custom layout actions (`playwrightCodeLensRunner.codeLens.customActions`).
- **Managed Report Server Lifecycle & Interactive Controls**:
  - Managed single active report server terminal backed by `ReportSessionManager` — opening a new report automatically cancels any existing report server to avoid orphaned CLI processes and port conflicts.
  - Added **Stop Report Server** (`playwrightCodeLensRunner.stopReportServer`) and **Restart Report Server** (`playwrightCodeLensRunner.restartReportServer`) commands with inline action buttons in the Playwright Artifacts and Runs sidebars.
  - Added **Stop Interactive Session** (`playwrightCodeLensRunner.stopInteractiveSession`) command to terminate running Playwright UI or Inspector sessions.
  - Sidebar tree view shows real-time active report status (`Active: Report (<name>)`) and marks serving report artifacts with active status and inline controls.
- **Companion Runner, Browser Settings & Run Controls**:
  - Added `playwrightCodeLensRunner.browser` top-level setting with fallback hierarchy across companion, Flake Lab, and inspector runs.
  - Added project alias and case-insensitive substring matching (e.g. `chromium` matches `Desktop Chrome`).
  - Added `playwrightCodeLensRunner.companion.showCliOutput` setting (`never`, `on-run`, `on-failure`).
  - Added `playwrightCodeLensRunner.flakeLab.size` setting and **Run Flake Lab with Custom Count…** (`playwrightCodeLensRunner.flakeLabWithSize`) command.
  - Added **Cancel Companion Run** (`playwrightCodeLensRunner.cancelCompanionRun`) command with inline stop buttons.
  - Added multi-run history retention (`playwrightCodeLensRunner.sidebar.historySize`) and **Clear Run History** (`playwrightCodeLensRunner.clearRuns`) command.


## 3.3.0 - 2026-09-04

- Add **Run Companion Test (Normal CLI Run)** action to the **More…** quick pick menu and Command Palette (`playwrightCodeLensRunner.runCompanion`), supporting standard single Playwright companion executions alongside Flake Lab stress testing.
- Live test progress display: parses Playwright line reporter output during execution and renders individual test status icons (`running`, `passed`, `failed`, `skipped`) and active test titles live in the Playwright Runs sidebar.
- Maintain a single global Playwright UI or Inspector terminal: launching another interactive action replaces the current session automatically instead of reporting that the target is already running.
- Add `playwrightCodeLensRunner.sidebar.runsEnabled` setting: disable it to hide the managed Runs dashboard and launch companion runs (Normal Companion Run, Flake Lab, or failed reruns) directly in an integrated terminal.
- Fixed **Rerun Failed** regex filter bug: sanitized `titlePath` entries to prevent duplicate filename segments in `--grep` regexes, resolving `Error: No tests found.`.
- Prevent report server port collisions by assigning dynamic ports (`--port 0`) when opening HTML reports.
- Overhauled Playwright sidebar views with Codicon header action buttons, inline hover actions on tree items, and rich Markdown tooltips.

## 3.2.0 - 2026-09-02

- Keep a single global Playwright UI or Inspector terminal. Launching another interactive action now cancels the current session and starts the new request instead of reporting that the target is already running.
- Add `playwrightCodeLensRunner.sidebar.runsEnabled`. Disable it to hide the managed Runs dashboard and launch Flake Lab or failed-test rerun commands directly in an integrated terminal while retaining the Artifacts view.

## 3.1.1 - 2026-08-07

- Added **Run Companion Test (Normal CLI Run)** action to the **More…** quick pick menu and Command Palette (`playwrightCodeLensRunner.runCompanion`), allowing single Playwright companion runs without Flake Lab's repeating overhead.
- Immediate sidebar auto-focus: launching a companion run (**Run Companion**, **Flake Lab**, or **Rerun Failed**) opens and focuses the **Playwright Runs** sidebar view instantly at launch time.
- Live test progress display: parses Playwright line reporter output during execution and renders active test title (`running · <Active Test Title>`) live in the primary sidebar tree view.
- Fixed **Rerun Failed** regex filter bug: sanitized `titlePath` entries to prevent duplicate filename segments in `--grep` regexes, resolving `Error: No tests found.`.
- Overhauled primary sidebar views (**PLAYWRIGHT RUNS** and **PLAYWRIGHT ARTIFACTS**): added Codicon section header action buttons, inline hover context actions on tree items, and rich Markdown tooltips.

## 3.1.0 - 2026-08-06

- Add companion-owned Flake Lab runs, changed/last-failed UI workflows, tag actions, remote UI profiles, and a Playwright Activity Bar view for local CLI summaries and artifacts. Native results remain owned by Microsoft Playwright Testing.

## 3.0.1 - 2026-08-06

- Automatically discover and live-refresh conventional variant Playwright configs such as `playwright.db.config.ts`, `playwright.no-db.config.ts`, and `playwright.pdf.config.ts`.
- Rename the Command Palette entry to **Select CLI Config for Current File** and document its persisted per-file companion CLI selection.
- Make config-picker filenames the primary label, with concise workspace-relative paths and discovery status as secondary context.
- Add extension-host coverage for variant config ownership and watcher-driven refresh.

## 3.0.0 - 2026-08-06

- Added `full`, `compact`, and `custom` CodeLens layouts with independently configurable file, suite, and test actions. CLI config selection and generated-case selection are first-class `config` and `cases` actions.
- Added fast file-scoped Playwright discovery with bounded concurrency, cancellable version probes, per-file caching, and portable, regex-safe file filters for discovery, Inspector, and UI.
- Added noninteractive ownership resolution for overlapping configs. Explicit CLI config choices are revalidated and persisted per file, cross-root and sibling `testDir` layouts are supported, and file-system changes refresh selected/discovered owners instead of relying on config-directory ancestry alone.
- Clarified generated-case scope: Microsoft-owned Run/Debug and direct companion Inspector/UI target the complete generated declaration, while **Cases (N)…** selects one exact Inspector/UI case using the declaration line plus file- and title-boundary-aware grep.
- Added editor discovery-failure lenses, a sanitized diagnostics channel, Details and Retry commands, and configured-Playwright-file/config fallback when those commands are invoked from the Command Palette.
- Added **More Playwright Actions…**, **Pick an Exact Generated Case**, and **Select CLI Config for File** commands.
- Forced discovery now re-probes the Playwright CLI version, allowing an upgraded installation to recover without reloading VS Code.
- Native file Run/Debug now dispatches its URI directly to Microsoft Testing without requiring companion CLI discovery or config selection.
- Workspace-scoped target identities prevent shared config paths from colliding in multi-root workspaces, and automatic config discovery no longer stops after 50 configs.
- Inspector/UI scopes combine declaration lines with exact title boundaries, preserving nested file paths, distinguishing flattened title collisions, and accepting Playwright tags attached to configs, `describe` blocks, and tests.
- Expanded unit and extension-host coverage for layouts, generated cases, safe discovery filters, sensitive diagnostics, sibling and overlapping configs, persisted ownership, refresh routing, and command registration.
- Kept Microsoft Playwright as the sole native TestController and retained the `{ discovery, projects, bridge }` extension API.

## 2.1.0 - 2026-08-06

- Released version 2.1 as a clean break from the original v1 runner.
- Renamed every command, setting, configuration listener, and persisted project key from `playwrightCliRunner.*` to `playwrightCodeLensRunner.*`. The marketplace identity remains `rungruch.playwright-codelens-runner`; no old aliases or state migration are provided.
- Removed all v1 compatibility: legacy command aliases and argument normalization, `playwrightrunner.*` setting fallbacks and the migration command, legacy variable aliases such as `${workspaceRoot}` and `${currentFile}`, and obsolete project-picker seeding.
- Removed stale repository content: old launch and task definitions tied to retired build tooling and the legacy scratch fixture; obsolete extension recommendations and ignored-state entries; unused basic-fixture specs; and the internal 2.0 rewrite diary. Pruned unused JSON-report model fields while retaining the active discovery parser.
- Raised requirements to VS Code `^1.125.0` on the extension host and Node.js `>=22.13.0` for contributors (Node.js 24 LTS recommended).
- Adopted TypeScript 7 as the primary compiler using Microsoft's documented side-by-side arrangement: `@typescript/native` aliases `typescript@^7.0.2` for `tsc`, while `typescript` aliases `@typescript/typescript6@^6.0.2` for compiler-API consumers and `tsc6`. Added `typecheck` (TypeScript 7) and `typecheck:ts6` (temporary parity) commands, explicit `node` and `mocha` types, `moduleResolution: "Bundler"`, and stable type ordering, while preserving CommonJS/ES2022 output for extension-runtime stability.
- Converted the build, test-host, and cleanup scripts to ESM and pointed launch configurations at the active basic fixture.
- Recommended ESLint and Microsoft's native TypeScript preview extension, configured for the local TypeScript 7 compiler.
- Losslessly resized the marketplace icon to 256×256 to satisfy VS Code guidance without changing its design.
- Applied stable dependency updates: VS Code types `1.125.0`, `@vscode/test-cli` `0.0.15`, `@vscode/test-electron` `3.1.0`, `@vscode/vsce` `3.9.2`, ESLint `10.8`, typescript-eslint `8.66`, esbuild `0.28`, Mocha `11.8`, and Knip `6.31`. Added `@eslint/js` as a direct dependency. Kept `@types/node` on 22 so declarations match the VS Code extension runtime.
- Updated maintained Playwright fixtures to `1.62.1`; kept the compatibility fixture pinned to `1.38.0`.
- Added permanent quality commands: zero-warning ESLint and `check:unused` via Knip with explicit extension, test, script, and fixture entries.
- Extension export remains `{ discovery, projects, bridge }`.
- Expanded the extension-host test matrix: full basic fixture on the earliest tested VS Code 1.125 patch (`1.125.1`) and current stable `1.132.0`, a Playwright `1.38.0` compatibility smoke test on that earliest tested host, and an automated multi-root test covering both nested configurations and their CodeLens discovery. The official Playwright extension remains pinned at `1.1.19` in tests.

## 2.0.0 - 2026-08-05

- Rebranded the independent 2.0 rewrite as **Playwright CodeLens Runner** with the marketplace identity `rungruch.playwright-codelens-runner`.
- Reworked the extension into a required CodeLens companion for `ms-playwright.playwright`.
- Delegated editor Run and Debug actions to VS Code Testing so Microsoft remains the sole TestController and owns status, output, duration, and debugging.
- Added default CodeLens actions for files, nested `test.describe` suites, top-level tests, and duplicate titles.
- Added exact file-, suite-, and test-scoped Playwright UI and Inspector CLI operations with separately persisted CLI project selection.
- Added multiple-config, multi-root workspace, monorepo, config, working-directory, environment, and extra-option support for discovery and companion CLI tools.
- Retained HTML report, trace, codegen, refresh, rerun, and settings migration commands; added a command to open Microsoft Playwright settings.
- Removed the duplicate runner, TestController, live reporter, JSON report import, snapshot workflow, additional reporters, and Testing-item context contributions.
- Changed the extension API to expose `{ discovery, projects, bridge }`.
- Added the `playwrightCliRunner.*` settings namespace and assisted migration from `playwrightrunner.*`.
- Raised requirements to VS Code 1.93, Node.js 20, and Playwright Test 1.38.
- Fixed Inspector, UI, report, trace, and codegen terminals launching the VS Code Electron helper without Node mode on macOS.
- Fixed Inspector/UI title filters for Playwright's project/file prefix, title separators, and trailing tags.
- Collapsed loop-generated and data-driven tests at one source declaration into a single CodeLens group, with Inspector/UI scoped by `file:line`.
- Placed CLI file filters before variadic project options so scoped Inspector/UI commands cannot be consumed as project names.
- Added an Inspector-only browser setting that defaults to config behavior and can force a matching Chromium, Firefox, or WebKit project.
- Fixed stale targets after settings changes, nested config routing, config creation/deletion, unsupported-version upgrades, duplicated project CodeLens entries, stale CLI projects, empty-setting precedence, custom-layout activation, and legacy string arguments.

## 1.4.1 - 2023-07-07

- Fix: #17 Fixed incorrect parsing of environment variables.


## 1.4.0 - 2022-11-14

- Feature: update inspector mode. Added --debug and --reporter=null to the inspector run options.
- Feature: add playwrightrunner.playwrightRunProject
- Feature: add playwrightrunner.playwrightDebugProject
- Feature: add playwrightrunner.playwrightInspectProject

## 1.3.0 - 2022-03-19

- Feature: supported "test.describe.parallel" "test.describe.only" "test.describe.serial.only" "test.describe.parallel.only".

## 1.2.1 - 2021-08-28

- Feature: Changed "playwright show-trace" from terminal startup to process startup.
- Feature: Changed "playwright codegen" from terminal startup to process startup.
- Feature: Changed the definition method of environment variables when starting the terminal.
- Fix: remove playwrightrunner.playwrightDebugOptions

## 1.1.0 - 2021-08-19

- Feature: add playwrightrunner.playwrightEnvironmentVariables
- Feature: remove playwrightrunner.playwrightDebugOptions
- Fix: Fixed an issue where command execution would fail if playwrightrunner.playwrightCommand was set.

## 1.0.0 - 2021-08-17

- Feature: supported codege form menue of explorer.
- Feature: supported "test.describe.serial".
- Feature: Changed the test case specification to a regular expression.
- Fix: Fixed an issue where multiple terminals would launch.

## 0.6.2 - 2021-08-14

- Feature: change terminal to debug console when run debug.
- Feature: remove setting value "playwrightrunner.playwrightPath"
- Feature: remove setting value "playwrightrunner.enableYarnPnpSupport"
- Feature: update Readme

## 0.5.2 - 2021-07-26

- Fix: faild when add option '--headed' on debug mode.

## 0.5.1 - 2021-07-21

- Fix: not show CodeLens on typescript(*.ts).

## 0.5.0 - 2021-07-21

- Fix: diseble jest mode. suported only playwright mode.

## 0.4.0 - 2021-07-11

- Feature: support show-trace command from menu of explorer(*.zip).
- Fix: show icon when status is timedOut on Test Report.

## 0.3.1 - 2021-07-09

- Fix: update README.md

## 0.3.0 - 2021-07-09

- Feature: update README.md
- Feature: support show playwright test report
- Feature: add shortcut menus on explorer for (*.ts,*.js,*.json)
- Fix: refactoring

## 0.2.2 - 2021-07-04

- Fix: rename inspector to inspect.

## 0.2.1 - 2021-07-03

- Feature: update README.md
- Fix: rename ${currentFileDir} -> ${currentFile}

## 0.2.0 - 2021-07-02

- Feature: refactor
- Feature: supported varibale ``${workspaceRoot}``,``${packageRoot}``,``${currentFile}``,``${fileExtname}``,``${fileBasenameNoExtension}``,``${fileBasename}``,``${fileDirname}``.
- Fix: bug
  
## 0.1.1 - 2021-06-29

- fix: Fixed an issue where playwrith options were not reflected.
- fix: rename inspector to inspect.
- fix: set set env:PWDEBUG=console shen debug mode.

## 0.1.0 - 2021-06-28

- Initial release
- fork firsttris/vscode-jest-runner version 0.4.44
- support playwright-test

---

The file format is based on [Keep a Changelog](http://keepachangelog.com/).
