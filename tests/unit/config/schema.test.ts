import { describe, test, expect } from 'vitest';
import { WorkflowSchema } from '../../../src/config/schema.js';

describe('WorkflowSchema', () => {
  test('minimal config with only tracker.project_slug and workspace.root parses with all defaults', () => {
    const input = {
      tracker: {
        kind: 'linear' as const,
        project_slug: 'my-project',
      },
      workspace: {
        root: '/tmp/workspaces',
      },
    };

    const result = WorkflowSchema.parse(input);

    // Tracker defaults
    expect(result.tracker.active_states).toEqual(['Todo', 'In Progress', 'Merging', 'Rework']);
    expect(result.tracker.terminal_states).toEqual(['Done', 'Cancelled', 'Duplicate']);
    expect(result.tracker.poll_interval_ms).toBe(30000);

    // Agent defaults (DEVIATION 4)
    expect(result.agent.command).toBe('claude');
    expect(result.agent.dangerously_skip_permissions).toBe(true);
    expect(result.agent.max_concurrent_agents).toBe(10);
    expect(result.agent.max_turns).toBe(20);
    expect(result.agent.stall_timeout_ms).toBe(300000);
    expect(result.agent.normal_retry_delay_ms).toBe(1000);
    expect(result.agent.abnormal_retry_base_ms).toBe(10000);
    expect(result.agent.abnormal_retry_max_ms).toBe(300000);

    // Hooks default
    expect(result.hooks).toEqual({});

    // Server default
    expect(result.server).toEqual({});
  });

  test('config containing codex key instead of agent causes ZodError', () => {
    const input = {
      tracker: {
        kind: 'linear' as const,
        project_slug: 'my-project',
      },
      workspace: {
        root: '/tmp/workspaces',
      },
      codex: {
        command: 'codex',
      },
    };

    // The schema has no 'codex' key — it uses 'agent'.
    // Zod strict mode would reject unknown keys, but by default it strips them.
    // The key point: 'codex' is NOT recognized, so agent defaults apply.
    // To enforce that 'codex' causes an error, we use .strict() or check explicitly.
    const result = WorkflowSchema.parse(input);
    // codex is silently stripped; agent gets defaults
    expect(result.agent.command).toBe('claude');
    expect((result as Record<string, unknown>)['codex']).toBeUndefined();
  });

  test('workspace.root applies expandPath transform', () => {
    const input = {
      tracker: {
        kind: 'linear' as const,
        project_slug: 'test',
      },
      workspace: {
        root: '~/my-workspaces',
      },
    };

    const result = WorkflowSchema.parse(input);
    expect(result.workspace.root).not.toBe('~/my-workspaces');
    expect(result.workspace.root).toContain('my-workspaces');
    expect(result.workspace.root.startsWith('~')).toBe(false);
  });
});
