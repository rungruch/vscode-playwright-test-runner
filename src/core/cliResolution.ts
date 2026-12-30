import { pathToFileURL } from 'url';
import { PackageManager, PnpFiles, detectPackageManager, findLocalPlaywrightCli, findPnpFiles } from './packageManager';

/**
 * A fully structured command: executable plus argv prefix. The runner always
 * spawns with `shell: false`; dynamic values are never interpolated into a
 * shell string.
 */
export interface CliCommand {
  executable: string;
  /** Arguments placed before the Playwright sub-command (e.g. ['--no-install', 'playwright'] for npx). */
  argsPrefix: string[];
  /** Human-readable origin for diagnostics. */
  source: 'explicit' | 'local-install' | 'package-manager';
}

export interface CliResolutionOptions {
  /** Explicit executable from settings (wins over detection). */
  executable?: string;
  /** Explicit argument prefix from settings. */
  arguments?: string[];
  /** Directory the CLI will run in (usually the config directory). */
  cwd: string;
  /** Workspace folder boundary for upward detection walks. */
  workspaceFolder?: string;
  /** Overridable for tests. */
  nodeExecutable?: string;
}

export interface EnvironmentForCliOptions {
  cwd?: string;
  workspaceFolder?: string;
}

// Discovery replaces the target and its command on package/lockfile rescans.
// Keep negative results too, and respect the terminal's workspace boundary.
const pnpByCommand = new WeakMap<CliCommand, { cwd: string; stop?: string; files?: PnpFiles }>();

function pnpForCli(cli: CliCommand, cwd: string, stop?: string): PnpFiles | undefined {
  const cached = pnpByCommand.get(cli);
  if (cached?.cwd === cwd && cached.stop === stop) { return cached.files; }
  const files = findPnpFiles(cwd, stop);
  pnpByCommand.set(cli, { cwd, stop, files });
  return files;
}

/**
 * Adds the runtime environment required by locally installed CLI entry points
 * and Yarn PnP (.pnp.cjs / .pnp.loader.mjs) configurations.
 * In a VS Code extension host, process.execPath is Electron's helper binary;
 * ELECTRON_RUN_AS_NODE makes that same binary behave as the Node runtime.
 */
export function environmentForCli(
  cli: CliCommand,
  environment: NodeJS.ProcessEnv,
  options?: EnvironmentForCliOptions,
): NodeJS.ProcessEnv {
  const result = { ...environment };
  if (cli.executable === process.execPath) {
    result.ELECTRON_RUN_AS_NODE = '1';
  }
  if (options?.cwd) {
    const pnp = pnpForCli(cli, options.cwd, options.workspaceFolder);
    if (pnp) {
      let nodeOptions = result.NODE_OPTIONS ?? '';
      if (pnp.pnpCjs && !nodeOptions.includes(pnp.pnpCjs)) {
        nodeOptions = nodeOptions ? `${nodeOptions} --require "${pnp.pnpCjs}"` : `--require "${pnp.pnpCjs}"`;
      }
      if (pnp.pnpLoader && !nodeOptions.includes(pnp.pnpLoader)) {
        nodeOptions = nodeOptions ? `${nodeOptions} --experimental-loader "${pathToFileURL(pnp.pnpLoader).href}"` : `--experimental-loader "${pathToFileURL(pnp.pnpLoader).href}"`;
      }
      if (nodeOptions) {
        result.NODE_OPTIONS = nodeOptions;
      }
    }
  }
  return result;
}

export function resolveCli(options: CliResolutionOptions): CliCommand {
  const explicit = options.executable?.trim();
  if (explicit) {
    return {
      executable: explicit,
      argsPrefix: sanitizeArguments(options.arguments),
      source: 'explicit',
    };
  }

  const local = findLocalPlaywrightCli(options.cwd, options.workspaceFolder);
  if (local) {
    // Run the local CLI through node directly: cross-platform, no .cmd shims,
    // no dependency on the global npm/npx installation.
    return {
      executable: options.nodeExecutable ?? process.execPath,
      argsPrefix: [local],
      source: 'local-install',
    };
  }

  return packageManagerCommand(detectPackageManager(options.cwd, options.workspaceFolder));
}

export function packageManagerCommand(manager: PackageManager, platform: NodeJS.Platform = process.platform): CliCommand {
  const win = platform === 'win32';
  switch (manager) {
    case 'pnpm':
      return { executable: win ? 'pnpm.cmd' : 'pnpm', argsPrefix: ['exec', 'playwright'], source: 'package-manager' };
    case 'yarn':
      return { executable: win ? 'yarn.cmd' : 'yarn', argsPrefix: ['playwright'], source: 'package-manager' };
    case 'bun':
      return { executable: win ? 'bun.exe' : 'bunx', argsPrefix: win ? ['x', '--no-install', 'playwright'] : ['--no-install', 'playwright'], source: 'package-manager' };
    case 'npm':
    default:
      return { executable: win ? 'npx.cmd' : 'npx', argsPrefix: ['--no-install', 'playwright'], source: 'package-manager' };
  }
}

function sanitizeArguments(args: string[] | undefined): string[] {
  if (!Array.isArray(args)) {
    return [];
  }
  return args.filter((a): a is string => typeof a === 'string' && a.length > 0);
}
