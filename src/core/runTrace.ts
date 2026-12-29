import { CompanionRunSummary } from './companionTypes';

/** Use this run's recorded attachments only; a stale "latest trace" is never substituted. */
export async function completedRunTrace(run: CompanionRunSummary | undefined,
  exists: (file: string) => Promise<boolean>): Promise<string | undefined> {
  if (!run || (run.status !== 'passed' && run.status !== 'failed')) { return undefined; }
  const candidates = ['failed', 'flaky'].flatMap((status) => (run.tests ?? [])
    .filter((test) => test.status === status).flatMap((test) => test.tracePaths ?? []));
  for (const file of new Set(candidates)) { if (await exists(file)) { return file; } }
  return undefined;
}
