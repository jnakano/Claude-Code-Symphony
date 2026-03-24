import { describe, test, expect, vi, afterEach } from 'vitest';
import { computeDelay, RetryQueue } from '../../../src/orchestrator/retry.js';
import type { AgentConfig } from '../../../src/config/schema.js';

const config: AgentConfig = {
  command: 'claude',
  dangerously_skip_permissions: true,
  max_concurrent_agents: 10,
  max_turns: 20,
  stall_timeout_ms: 300000,
  normal_retry_delay_ms: 1000,
  abnormal_retry_base_ms: 10000,
  abnormal_retry_max_ms: 300000,
};

describe('computeDelay', () => {
  test('normal mode, attempt 5 returns 1000', () => {
    expect(computeDelay('normal', 5, config)).toBe(1000);
  });

  test('abnormal mode, attempt 1 returns 10000', () => {
    expect(computeDelay('abnormal', 1, config)).toBe(10000);
  });

  test('abnormal mode, attempt 2 returns 20000', () => {
    expect(computeDelay('abnormal', 2, config)).toBe(20000);
  });

  test('abnormal mode, attempt 5 returns 160000', () => {
    expect(computeDelay('abnormal', 5, config)).toBe(160000);
  });

  test('abnormal mode, attempt 20 capped at 300000', () => {
    expect(computeDelay('abnormal', 20, config)).toBe(300000);
  });
});

describe('RetryQueue', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('dequeueReady returns only entries past their retryAt timestamp', () => {
    const queue = new RetryQueue();

    // Enqueue with a delay that has already passed
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    queue.enqueue('id-1', 'TEST-1', 'normal', 1, config);

    // Enqueue with a delay far in the future
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    queue.enqueue('id-2', 'TEST-2', 'abnormal', 1, config);

    // Now advance time past the normal delay but not the abnormal one
    vi.spyOn(Date, 'now').mockReturnValue(2500); // 1000 + 1000ms normal delay = 2000, so past

    const ready = queue.dequeueReady();
    expect(ready).toHaveLength(1);
    expect(ready[0].issueId).toBe('id-1');

    // id-2 should still be in the queue
    expect(queue.has('id-2')).toBe(true);
    expect(queue.has('id-1')).toBe(false);
  });
});
