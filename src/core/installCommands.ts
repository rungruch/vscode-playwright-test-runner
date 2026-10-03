export interface InstallBrowserOptions {
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  browsers?: ('chromium' | 'firefox' | 'webkit')[];
  withDeps?: boolean;
}

export function buildInstallBrowsersCommand(options: InstallBrowserOptions): string {
  const runner =
    options.packageManager === 'pnpm'
      ? 'pnpm exec playwright'
      : options.packageManager === 'yarn'
        ? 'yarn playwright'
        : options.packageManager === 'bun'
          ? 'bunx playwright'
          : 'npx playwright';

  const action = options.withDeps ? 'install --with-deps' : 'install';
  const targets = options.browsers && options.browsers.length > 0 ? ` ${options.browsers.join(' ')}` : '';
  return `${runner} ${action}${targets}`;
}

export interface InstallPlaywrightOptions {
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun';
  lang?: 'ts' | 'js';
  gha?: boolean;
  installDeps?: boolean;
  browsers?: ('chromium' | 'firefox' | 'webkit')[];
}

export function buildInstallPlaywrightCommand(options: InstallPlaywrightOptions): string {
  const init =
    options.packageManager === 'pnpm'
      ? 'pnpm create playwright'
      : options.packageManager === 'yarn'
        ? 'yarn create playwright'
        : options.packageManager === 'bun'
          ? 'bun create playwright'
          : 'npm init playwright@latest';

  const args: string[] = ['--yes', '"--"', '.'];
  if (options.browsers && options.browsers.length > 0) {
    for (const browser of options.browsers) {
      args.push(`--browser=${browser}`);
    }
  }
  if (options.lang === 'js') {
    args.push('--lang=js');
  }
  if (options.gha) {
    args.push('--gha');
  }
  if (options.installDeps) {
    args.push('--install-deps');
  }
  return `${init} ${args.join(' ')}`;
}

const MISSING_BROWSER_ERROR_PATTERNS = [
  "browserType.launch: Executable doesn't exist",
  'Please run the following command to download new browsers',
  'npx playwright install',
];

export function isMissingBrowserError(text: string): boolean {
  return MISSING_BROWSER_ERROR_PATTERNS.some((pattern) => text.includes(pattern));
}
