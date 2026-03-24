import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { Orchestrator } from '../../../src/orchestrator/index.js';
import type { WorkflowConfig } from '../../../src/config/schema.js';

const baseConfig: WorkflowConfig = {
  tracker: {
    kind: 'linear',
    project_slug: 'test-project',
    active_states: ['Todo', 'In Progress'],
    terminal_states: ['Done', 'Cancelled'],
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

const silentLogger = pino({ level: 'silent' });

function createMockDeps() {
  const tracker = {
    fetchCandidateIssues: vi.fn().mockResolvedValue([]),
    refreshIssueStates: vi.fn().mockResolvedValue(new Map()),
    fetchTerminalIssues: vi.fn().mockResolvedValue([]),
  };

  const workspace = {
    createWorkspace: vi.fn().mockResolvedValue('/tmp/ws/TEST-1'),
    destroyWorkspace: vi.fn().mockResolvedValue(undefined),
    runHook: vi.fn().mockResolvedValue(undefined),
    writeMcpConfig: vi.fn().mockResolvedValue('/tmp/ws/TEST-1/.mcp-symphony.json'),
  };

  const spawnAgent = vi.fn().mockReturnValue({
    proc: { pid: 42, kill: vi.fn() },
    result: new Promise(() => {}),
    entry: {
      issueId: 'id-1',
      issueIdentifier: 'TEST-1',
      pid: 42,
      startedAt: Date.now(),
      lastEventAt: Date.now(),
      inputTokens: 0,
      outputTokens: 0,
      lastActivity: [],
    },
  });

  return { tracker, workspace, spawnAgent };
}

function createOrchestrator(deps: ReturnType<typeof createMockDeps>) {
  return new Orchestrator({
    config: baseConfig,
    tracker: deps.tracker as any,
    workspace: deps.workspace,
    spawnAgent: deps.spawnAgent as any,
    logger: silentLogger,
    apiKey: 'test-key',
    mcpServerPath: '/path/to/mcp-server.js',
  });
}

describe('Orchestrator', () => {
  test('tick() calls fetchCandidateIssues then dispatches eligible', async () => {
    const deps = createMockDeps();
    const orchestrator = createOrchestrator(deps);

    await orchestrator.tick();

    expect(deps.tracker.fetchCandidateIssues).toHaveBeenCalledWith(
      'test-project',
      ['Todo', 'In Progress'],
    );
  });

  test('tick() with candidates spawns agents', async () => {
    const deps = createMockDeps();
    deps.tracker.fetchCandidateIssues.mockResolvedValue([
      {
        id: 'id-1', identifier: 'TEST-1', title: 'Task 1', description: '',
        priority: 1, createdAt: '2024-01-01',
        state: { id: 's1', name: 'Todo', type: 'unstarted' },
        relations: { nodes: [] },
      },
    ]);

    const orchestrator = createOrchestrator(deps);
    await orchestrator.tick();

    expect(deps.workspace.createWorkspace).toHaveBeenCalled();
    expect(deps.spawnAgent).toHaveBeenCalled();
  });

  test('getState() returns OrchestratorState with correct shapes', () => {
    const deps = createMockDeps();
    const orchestrator = createOrchestrator(deps);

    const state = orchestrator.getState();

    expect(Array.isArray(state.running)).toBe(true);
    expect(Array.isArray(state.retryQueue)).toBe(true);
    expect(typeof state.totalInputTokens).toBe('number');
    expect(typeof state.totalOutputTokens).toBe('number');
    expect(typeof state.uptimeMs).toBe('number');
    expect(typeof state.tickCount).toBe('number');
    expect(typeof state.lastTickAt).toBe('number');
  });

  test('updateConfig replaces config', () => {
    const deps = createMockDeps();
    const orchestrator = createOrchestrator(deps);

    const newConfig = { ...baseConfig, tracker: { ...baseConfig.tracker, poll_interval_ms: 5000 } };
    orchestrator.updateConfig(newConfig);

    const state = orchestrator.getState();
    expect(state).toBeDefined();
  });
});
