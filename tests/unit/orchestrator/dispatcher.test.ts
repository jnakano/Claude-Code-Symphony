import { describe, test, expect } from 'vitest';
import { isEligible, dispatchEligible, type DispatchContext } from '../../../src/orchestrator/dispatcher.js';
import type { LinearIssue } from '../../../src/tracker/types.js';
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

function makeIssue(overrides: Partial<LinearIssue> = {}): LinearIssue {
  return {
    id: 'issue-1',
    identifier: 'TEST-1',
    title: 'Test Issue',
    description: 'desc',
    priority: 2,
    createdAt: '2024-01-01',
    state: { id: 's1', name: 'Todo', type: 'unstarted' },
    relations: { nodes: [] },
    ...overrides,
  };
}

function makeCtx(overrides: Partial<DispatchContext> = {}): DispatchContext {
  return {
    running: new Map(),
    claimed: new Set(),
    config: baseConfig,
    ...overrides,
  };
}

describe('isEligible', () => {
  test('issue already in running is ineligible', () => {
    const issue = makeIssue();
    const running = new Map<string, RunningEntry>();
    running.set('issue-1', {
      issueId: 'issue-1', issueIdentifier: 'TEST-1',
      pid: 1, startedAt: 0, lastEventAt: 0, inputTokens: 0, outputTokens: 0,
    });
    expect(isEligible(issue, makeCtx({ running }))).toBe(false);
  });

  test('issue at max concurrency is ineligible', () => {
    const issue = makeIssue();
    const running = new Map<string, RunningEntry>();
    // Fill to max
    for (let i = 0; i < 10; i++) {
      running.set(`other-${i}`, {
        issueId: `other-${i}`, issueIdentifier: `O-${i}`,
        pid: i, startedAt: 0, lastEventAt: 0, inputTokens: 0, outputTokens: 0,
      });
    }
    expect(isEligible(issue, makeCtx({ running }))).toBe(false);
  });

  test('issue in Todo with active blocker is ineligible', () => {
    const issue = makeIssue({
      state: { id: 's1', name: 'Todo', type: 'unstarted' },
      relations: {
        nodes: [{
          type: 'blocks',
          relatedIssue: {
            id: 'blocker', identifier: 'BLK-1',
            state: { id: 's2', name: 'In Progress', type: 'started' },
          },
        }],
      },
    });
    expect(isEligible(issue, makeCtx())).toBe(false);
  });

  test('issue in In Progress with active blocker is still eligible', () => {
    const issue = makeIssue({
      state: { id: 's1', name: 'In Progress', type: 'started' },
      relations: {
        nodes: [{
          type: 'blocks',
          relatedIssue: {
            id: 'blocker', identifier: 'BLK-1',
            state: { id: 's2', name: 'Todo', type: 'unstarted' },
          },
        }],
      },
    });
    expect(isEligible(issue, makeCtx())).toBe(true);
  });
});

describe('dispatchEligible', () => {
  test('sorts by priority ascending', () => {
    const issues = [
      makeIssue({ id: 'a', priority: 3 }),
      makeIssue({ id: 'b', priority: 1 }),
    ];
    const result = dispatchEligible(issues, makeCtx());
    expect(result[0].priority).toBe(1);
    expect(result[1].priority).toBe(3);
  });
});
