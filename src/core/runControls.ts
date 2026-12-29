export type Workers = 'config' | number | string;
export type SnapshotMode = 'config' | 'all' | 'changed' | 'missing' | 'none';
export type UpdateSourceMethod = 'config' | 'patch' | '3way' | 'overwrite';
export type ControlledFlag = 'headed' | 'workers' | 'trace' | 'updateSnapshots' | 'updateSourceMethod';

/** Canonical CLI token, or undefined for invalid input. */
export function validateWorkers(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') { return undefined; }
  const text = String(value).trim();
  if (text === 'config') { return text; }
  if (!/^[1-9]\d*%?$/.test(text)) { return undefined; }
  const amount = Number(text.replace('%', ''));
  return Number.isSafeInteger(amount) && amount > 0 ? text : undefined;
}

export function customRunControl(args: readonly string[], flag: ControlledFlag): boolean {
  const long = { headed: '--headed', workers: '--workers', trace: '--trace',
    updateSnapshots: '--update-snapshots', updateSourceMethod: '--update-source-method' }[flag];
  return args.some((arg) => arg === long || arg.startsWith(`${long}=`)
    || (flag === 'workers' && /^-j(?:\d|=|$)/.test(arg))
    || (flag === 'updateSnapshots' && /^-u(?:=|[a-z]|$)/.test(arg))
    || ((flag === 'workers' || flag === 'headed') && arg === '--debug'));
}
