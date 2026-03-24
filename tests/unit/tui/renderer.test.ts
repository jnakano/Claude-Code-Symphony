import { describe, test, expect } from 'vitest';
import { renderState } from '../../../src/tui/renderer.js';
import type { OrchestratorState } from '../../../src/orchestrator/index.js';

describe('renderState', () => {
  test('state with 2 running + 1 retry contains all identifiers', () => {
    const state: OrchestratorState = {
      running: [
        {
          issueId: 'id-1', issueIdentifier: 'TEST-1', sessionId: 'sess-abc123',
          pid: 1, startedAt: 1000, lastEventAt: 2000, inputTokens: 500, outputTokens: 200,
          lastActivity: [],
        },
        {
          issueId: 'id-2', issueIdentifier: 'TEST-2', sessionId: 'sess-def456',
          pid: 2, startedAt: 1000, lastEventAt: 2000, inputTokens: 1000, outputTokens: 400,
          lastActivity: [],
        },
      ],
      retryQueue: [
        { issueId: 'id-3', issueIdentifier: 'TEST-3', mode: 'abnormal', attempt: 2, retryAt: 999999 },
      ],
      totalInputTokens: 1500,
      totalOutputTokens: 600,
      uptimeMs: 60000,
    };

    const output = renderState(state);

    expect(output).toContain('TEST-1');
    expect(output).toContain('TEST-2');
    expect(output).toContain('TEST-3');
  });

  test('state with 0 running contains "No running issues"', () => {
    const state: OrchestratorState = {
      running: [],
      retryQueue: [],
      totalInputTokens: 0,
      totalOutputTokens: 0,
      uptimeMs: 0,
    };

    const output = renderState(state);
    expect(output).toContain('No running issues');
  });

  test('output is a string (no side effects)', () => {
    const state: OrchestratorState = {
      running: [],
      retryQueue: [],
      totalInputTokens: 0,
      totalOutputTokens: 0,
      uptimeMs: 5000,
    };

    const output = renderState(state);
    expect(typeof output).toBe('string');
  });

  test('detail mode renders lastActivity lines for running entries', () => {
    const state: OrchestratorState = {
      running: [
        {
          issueId: 'id-1', issueIdentifier: 'TEST-1', sessionId: 'sess-abc',
          pid: 1, startedAt: 1000, lastEventAt: 2000, inputTokens: 10, outputTokens: 50,
          lastActivity: ['Analyzing the codebase...', '▶ Read src/index.ts'],
        },
      ],
      retryQueue: [],
      totalInputTokens: 10,
      totalOutputTokens: 50,
      uptimeMs: 5000,
    };

    const withDetail = renderState(state, 80, true);
    const withoutDetail = renderState(state, 80, false);

    expect(withDetail).toContain('Analyzing the codebase...');
    expect(withDetail).toContain('▶ Read src/index.ts');
    expect(withoutDetail).not.toContain('Analyzing the codebase...');
  });

  test('detail mode hint shows (on) when active', () => {
    const state: OrchestratorState = {
      running: [], retryQueue: [],
      totalInputTokens: 0, totalOutputTokens: 0, uptimeMs: 0,
    };
    expect(renderState(state, 80, true)).toContain('[d] detail (on)');
    expect(renderState(state, 80, false)).toContain('[d] detail');
    expect(renderState(state, 80, false)).not.toContain('(on)');
  });
});
