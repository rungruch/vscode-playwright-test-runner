import * as vscode from 'vscode';
import { discoveryKey, targetIdFromDiscoveryKey } from './core/discoveryCache';
import { DiscoveredConfig } from './core/model';
import { ScopedTaskQueue } from './core/scopedTaskQueue';
import { probeCliVersion } from './executor';
import { RunTarget } from './runTarget';

type DiscoveryTask = (revision: number, token: vscode.CancellationToken) => Promise<DiscoveredConfig | undefined>;

/** A caller can stop waiting independently of other clients of the same CLI job. */
export class DiscoveryScheduler implements vscode.Disposable {
  private readonly inflight = new Map<string, Promise<DiscoveredConfig | undefined>>();
  private readonly versionInflight = new Map<string, ReturnType<typeof probeCliVersion>>();
  private readonly forced = new ScopedTaskQueue<DiscoveredConfig | undefined>();
  private readonly targetRevisions = new Map<string, number>();
  private readonly targetCancellation = new Map<string, vscode.CancellationTokenSource>();
  private readonly limiter = new AsyncLimiter(4);

  get activeTargets() { return this.targetCancellation.keys(); }

  revisionFor(targetId: string): number {
    return this.targetRevisions.get(targetId) ?? 0;
  }

  force(targetId: string, scope: string, token: vscode.CancellationToken | undefined,
    task: () => Promise<DiscoveredConfig | undefined>): Promise<DiscoveredConfig | undefined> {
    return waitForCaller(this.forced.run(targetId, scope, task), token);
  }

  schedule(targetId: string, scopeFile: string | undefined, callerToken: vscode.CancellationToken | undefined,
    discover: DiscoveryTask): Promise<DiscoveredConfig | undefined> {
    const key = discoveryKey(targetId, scopeFile);
    const { inflight } = this;
    const existing = inflight.get(key);
    if (existing) { return waitForCaller(existing, callerToken); }
    const revision = this.revisionFor(targetId);
    const { token } = this.cancellationForTarget(targetId);
    const task = this.limiter.run(() => discover(revision, token), Boolean(scopeFile), token);
    const tracked = task.finally(() => {
      if (inflight.get(key) === tracked) {
        inflight.delete(key);
      }
    });
    inflight.set(key, tracked);
    return waitForCaller(tracked, callerToken);
  }

  probeVersion(
    target: RunTarget,
    token: vscode.CancellationToken,
  ): Promise<{ output: string; ok: boolean; timedOut: boolean }> {
    const existing = this.versionInflight.get(target.id);
    if (existing) {
      return existing;
    }
    const probe = probeCliVersion(target.cli, target.cwd, target.env, token).finally(() => {
      if (this.versionInflight.get(target.id) === probe) {
        this.versionInflight.delete(target.id);
      }
    });
    this.versionInflight.set(target.id, probe);
    return probe;
  }

  private cancellationForTarget(targetId: string): vscode.CancellationTokenSource {
    let source = this.targetCancellation.get(targetId);
    if (!source) {
      source = new vscode.CancellationTokenSource();
      this.targetCancellation.set(targetId, source);
    }
    return source;
  }

  invalidate(targetId: string): void {
    this.targetRevisions.set(targetId, this.revisionFor(targetId) + 1);
    const cancellation = this.targetCancellation.get(targetId);
    cancellation?.cancel();
    cancellation?.dispose();
    this.targetCancellation.delete(targetId);
    this.versionInflight.delete(targetId);
    for (const key of this.inflight.keys()) {
      if (targetIdFromDiscoveryKey(key) === targetId) { this.inflight.delete(key); }
    }
  }

  dispose(): void {
    for (const id of this.activeTargets) { this.invalidate(id); }
    this.limiter.dispose();
  }
}

export async function runWithConcurrency<T>(items: readonly T[], limit: number, task: (item: T) => Promise<unknown>): Promise<void> {
  let index = 0;
  const worker = async (): Promise<void> => {
    while (index < items.length) {
      const current = items[index++];
      if (current !== undefined) {
        await task(current);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

export function waitForCaller<T>(task: Promise<T>, token?: vscode.CancellationToken): Promise<T | undefined> {
  if (!token) {
    return task;
  }
  if (token.isCancellationRequested) {
    return Promise.resolve(undefined);
  }
  return new Promise<T | undefined>((resolve, reject) => {
    let settled = false;
    const cancellation = token.onCancellationRequested(() => {
      if (!settled) {
        settled = true;
        resolve(undefined);
      }
    });
    void task.then(
      (value) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (error: unknown) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      },
    ).finally(() => cancellation.dispose());
  });
}

class AsyncLimiter {
  private active = 0;
  private readonly queue: Array<{
    task: () => Promise<unknown>;
    priority: boolean;
    cancellation?: vscode.Disposable;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private disposed = false;

  constructor(private readonly limit: number) {}

  run<T>(task: () => Promise<T>, priority = false, token?: vscode.CancellationToken): Promise<T | undefined> {
    if (this.disposed || token?.isCancellationRequested) {
      return Promise.resolve(undefined);
    }
    return new Promise<T | undefined>((resolve, reject) => {
      const entry: (typeof this.queue)[number] = {
        task,
        priority,
        resolve: (value) => resolve(value as T | undefined),
        reject,
      };
      entry.cancellation = token?.onCancellationRequested(() => {
        const index = this.queue.indexOf(entry);
        if (index >= 0) {
          this.queue.splice(index, 1);
          entry.cancellation?.dispose();
          resolve(undefined);
        }
      });
      this.queue.push(entry);
      this.pump();
    });
  }

  private pump(): void {
    while (!this.disposed && this.active < this.limit && this.queue.length > 0) {
      const priorityIndex = this.queue.findIndex((entry) => entry.priority);
      const [entry] = this.queue.splice(priorityIndex < 0 ? 0 : priorityIndex, 1);
      if (!entry) {
        return;
      }
      entry.cancellation?.dispose();
      this.active++;
      void entry.task()
        .then(entry.resolve, entry.reject)
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.queue.splice(0)) {
      entry.cancellation?.dispose();
      entry.resolve(undefined);
    }
  }
}
