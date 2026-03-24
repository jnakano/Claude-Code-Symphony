import { describe, test, expect, vi } from 'vitest';
import { isStalled, reconcile } from '../../../src/orchestrator/reconciler.js';
import type { RunningEntry } from '../../../src/agent/types.js';
import type { WorkflowConfig } from '../../../src/config/schema.js';

const baseConfig: WorkflowConfig = {
  tracker: {
    kind: 'linear',
    project_slug: 'test',
    active_states: ['Todo', 'In Progress', 'Merging', 'Rework'],
    terminal_states: ['Done', 'Cancelled', 'Duplicate'],
    poll_interval_ms: 30000,
  },
  workspace: { root: '/tmp/ws' },
  hooks: {},
  agent: {
    command: 'claude',
    dangerously_skip_permissions: true,
    max_concurrent_agents: 10,
    max_turns: 20,
    stall_timeout_ms: 300000,
    normal_retry_delay_ms: 1000,
    abnormal_retry_base_ms: 10000,
    abnormal_retry_max_ms: 300000,
  },
  server: {},
};

function makeEntry(overrides: Partial<RunningEntry> = {}): RunningEntry {
  return {
    issueId: 'i1',
    issueIdentifier: 'TEST-1',
    pid: 1,
    startedAt: Date.now(),
    lastEventAt: Date.now(),
    inputTokens: 0,
    outputTokens: 0,
    ...overrides,
  };
}

describe('isStalled', () => {
  test('entry with lastEventAt 10 min ago, stallTimeout 5 min returns true', () => {
    const tenMinAgo = Date.now() - 10 * 60 * 1000;
    const entry = makeEntry({ lastEventAt: tenMinAgo });
    expect(isStalled(entry, 5 * 60 * 1000)).toBe(true);
  });

  test('entry with recent lastEventAt returns false', () => {
    const entry = makeEntry({ lastEventAt: Date.now() });
    expect(isStalled(entry, 300000)).toBe(false);
  });
});

describe('reconcile', () => {
  test('terminal state triggers destroyWorkspace and entry in terminated', async () => {
    const running = new Map<string, RunningEntry>();
    running.set('id-1', makeEntry({ issueId: 'id-1' }));

    const destroyWorkspace = vi.fn().mockResolvedValue(undefined);
    const tracker = {
      refreshIssueStates: vi.fn().mockResolvedValue(
        new Map([['id-1', { id: 's1', name: 'Done', type: 'completed' }]]),
      ),
    };

    const result = await reconcile(running, {
      tracker: tracker as any,
      workspace: { destroyWorkspace },
      config: baseConfig,
    });

    expect(destroyWorkspace).toHaveBeenCalledWith('id-1');
    expect(result.terminated).toContain('id-1');
    expect(running.has('id-1')).toBe(false);
  });

  test('state not in active_states and not terminal → stopped, destroyWorkspace NOT called', async () => {
    const running = new Map<string, RunningEntry>();
    running.set('id-1', makeEntry({ issueId: 'id-1' }));

    const destroyWorkspace = vi.fn().mockResolvedValue(undefined);
    const tracker = {
      refreshIssueStates: vi.fn().mockResolvedValue(
        new Map([['id-1', { id: 's1', name: 'Backlog', type: 'backlog' }]]),
      ),
    };

    const result = await reconcile(running, {
      tracker: tracker as any,
      workspace: { destroyWorkspace },
      config: baseConfig,
    });

    expect(destroyWorkspace).not.toHaveBeenCalled();
    expect(result.stopped).toContain('id-1');
    expect(running.has('id-1')).toBe(false);
  });

  test('active state → entry in updated, not removed', async () => {
    const running = new Map<string, RunningEntry>();
    running.set('id-1', makeEntry({ issueId: 'id-1' }));

    const destroyWorkspace = vi.fn().mockResolvedValue(undefined);
    const tracker = {
      refreshIssueStates: vi.fn().mockResolvedValue(
        new Map([['id-1', { id: 's1', name: 'In Progress', type: 'started' }]]),
      ),
    };

    const result = await reconcile(running, {
      tracker: tracker as any,
      workspace: { destroyWorkspace },
      config: baseConfig,
    });

    expect(result.updated).toContain('id-1');
    expect(running.has('id-1')).toBe(true);
  });
});
