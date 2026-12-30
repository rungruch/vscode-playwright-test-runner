import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { CliCommand } from './core/cliResolution';
import { spawnCommand, SpawnOptions } from './executor';

/** Keep reporter output separate from config logs, including concurrent file lists. */
export async function runDiscoveryCommand(cli: CliCommand, args: string[],
  options: Omit<SpawnOptions, 'onStdout' | 'onStderr'>) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'playwright-codelens-list-'));
  try {
    const file = path.join(directory, 'report.json');
    let stdout = '';
    let stderr = '';
    const result = await spawnCommand(cli, args, {
      ...options,
      // Playwright 1.38 uses NAME. Newer reporters prefer FILE over NAME.
      env: { ...options.env, PLAYWRIGHT_JSON_OUTPUT_NAME: file, PLAYWRIGHT_JSON_OUTPUT_FILE: file },
      onStdout: text => { stdout += text; },
      onStderr: text => { stderr += text; },
    }).outcome;
    if (!result.cancelled && !result.timedOut) {
      try {
        return { result, stderr, report: await fs.readFile(file, 'utf8'), source: 'file' as const };
      } catch (error) {
        // Custom CLI wrappers may only support the stdout reporter.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
      }
    }
    return { result, stderr, report: stdout, source: 'stdout' as const };
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
