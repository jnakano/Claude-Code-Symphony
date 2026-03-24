import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { LinearTracker, hasUnresolvedBlockers } from '../../../src/tracker/linear.js';
import type { LinearIssue } from '../../../src/tracker/types.js';

describe('LinearTracker', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('fetchCandidateIssues', () => {
    test('query contains "relations {" and does NOT contain "inverseRelations"', async () => {
      let capturedBody = '';
      globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string;
        return new Response(JSON.stringify({ data: { issues: { nodes: [] } } }));
      });

      const tracker = new LinearTracker('test-key', 'https://mock.linear.app/graphql');
      await tracker.fetchCandidateIssues('proj-1', ['Todo']);

      expect(capturedBody).toContain('relations {');
      expect(capturedBody).not.toContain('inverseRelations');
    });
  });

  describe('refreshIssueStates', () => {
    test('query contains "issues(filter:" and does NOT contain "nodes(ids:"', async () => {
      let capturedBody = '';
      globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string;
        return new Response(
          JSON.stringify({
            data: {
              issues: {
                nodes: [
                  { id: 'id-1', state: { id: 's1', name: 'In Progress', type: 'started' } },
                  { id: 'id-2', state: { id: 's2', name: 'Done', type: 'completed' } },
                ],
              },
            },
          }),
        );
      });

      const tracker = new LinearTracker('test-key', 'https://mock.linear.app/graphql');
      const result = await tracker.refreshIssueStates(['id-1', 'id-2']);

      expect(capturedBody).toContain('issues(filter:');
      expect(capturedBody).not.toContain('nodes(ids:');

      expect(result.get('id-1')).toEqual({ id: 's1', name: 'In Progress', type: 'started' });
      expect(result.get('id-2')).toEqual({ id: 's2', name: 'Done', type: 'completed' });
    });
  });
});

describe('hasUnresolvedBlockers', () => {
  const makeIssue = (relations: LinearIssue['relations']['nodes']): LinearIssue => ({
    id: 'issue-1',
    identifier: 'TEST-1',
    title: 'Test Issue',
    description: 'desc',
    priority: 1,
    createdAt: '2024-01-01',
    state: { id: 's1', name: 'Todo', type: 'unstarted' },
    relations: { nodes: relations },
  });

  test('returns true for issue with active blocker', () => {
    const issue = makeIssue([
      {
        type: 'blocks',
        relatedIssue: {
          id: 'blocker-1',
          identifier: 'BLK-1',
          state: { id: 's2', name: 'In Progress', type: 'started' },
        },
      },
    ]);
    expect(hasUnresolvedBlockers(issue)).toBe(true);
  });

  test('returns false for issue with completed blocker', () => {
    const issue = makeIssue([
      {
        type: 'blocks',
        relatedIssue: {
          id: 'blocker-1',
          identifier: 'BLK-1',
          state: { id: 's2', name: 'Done', type: 'completed' },
        },
      },
    ]);
    expect(hasUnresolvedBlockers(issue)).toBe(false);
  });

  test('returns false for issue with cancelled blocker', () => {
    const issue = makeIssue([
      {
        type: 'blocks',
        relatedIssue: {
          id: 'blocker-1',
          identifier: 'BLK-1',
          state: { id: 's2', name: 'Cancelled', type: 'cancelled' },
        },
      },
    ]);
    expect(hasUnresolvedBlockers(issue)).toBe(false);
  });

  test('returns false for issue with no relations', () => {
    const issue = makeIssue([]);
    expect(hasUnresolvedBlockers(issue)).toBe(false);
  });
});
