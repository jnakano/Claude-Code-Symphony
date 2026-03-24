import type { AgentConfig } from '../config/schema.js';

export interface RetryEntry {
  issueId: string;
  issueIdentifier: string;
  mode: 'normal' | 'abnormal';
  attempt: number;
  retryAt: number;
}

export function computeDelay(
  mode: 'normal' | 'abnormal',
  attempt: number,
  config: AgentConfig,
): number {
  if (mode === 'normal') {
    return config.normal_retry_delay_ms;
  }
  return Math.min(
    config.abnormal_retry_base_ms * 2 ** (attempt - 1),
    config.abnormal_retry_max_ms,
  );
}

export class RetryQueue {
  private entries = new Map<string, RetryEntry>();

  enqueue(
    issueId: string,
    issueIdentifier: string,
    mode: 'normal' | 'abnormal',
    attempt: number,
    config: AgentConfig,
  ): void {
    const retryAt = Date.now() + computeDelay(mode, attempt, config);
    this.entries.set(issueId, { issueId, issueIdentifier, mode, attempt, retryAt });
  }

  dequeueReady(): RetryEntry[] {
    const now = Date.now();
    const ready: RetryEntry[] = [];

    for (const [id, entry] of this.entries) {
      if (now >= entry.retryAt) {
        ready.push(entry);
        this.entries.delete(id);
      }
    }

    return ready;
  }

  remove(issueId: string): void {
    this.entries.delete(issueId);
  }

  has(issueId: string): boolean {
    return this.entries.has(issueId);
  }

  getAll(): RetryEntry[] {
    return Array.from(this.entries.values());
  }
}
