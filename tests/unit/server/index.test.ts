import { describe, test, expect, vi } from 'vitest';
import request from 'supertest';
import { createServer } from '../../../src/server/index.js';
import type { OrchestratorState } from '../../../src/orchestrator/index.js';

const mockState: OrchestratorState = {
  running: [
    {
      issueId: 'id-1',
      issueIdentifier: 'TEST-1',
      sessionId: 'sess-1',
      pid: 42,
      startedAt: 1000,
      lastEventAt: 2000,
      inputTokens: 500,
      outputTokens: 200,
    },
  ],
  retryQueue: [],
  totalInputTokens: 500,
  totalOutputTokens: 200,
  uptimeMs: 60000,
};

describe('HTTP API', () => {
  test('GET /api/v1/state returns 200 with JSON containing running array', async () => {
    const getState = vi.fn().mockReturnValue(mockState);
    const onRefresh = vi.fn();
    const app = createServer(getState, onRefresh);

    const res = await request(app).get('/api/v1/state');

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('running');
    expect(Array.isArray(res.body.running)).toBe(true);
    expect(res.body.running).toHaveLength(1);
  });

  test('GET /api/v1/MISSING-123 returns 404', async () => {
    const getState = vi.fn().mockReturnValue(mockState);
    const onRefresh = vi.fn();
    const app = createServer(getState, onRefresh);

    const res = await request(app).get('/api/v1/MISSING-123');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not found' });
  });

  test('GET /api/v1/TEST-1 returns 200 with entry', async () => {
    const getState = vi.fn().mockReturnValue(mockState);
    const onRefresh = vi.fn();
    const app = createServer(getState, onRefresh);

    const res = await request(app).get('/api/v1/TEST-1');

    expect(res.status).toBe(200);
    expect(res.body.issueIdentifier).toBe('TEST-1');
  });

  test('POST /api/v1/refresh returns 202 and onRefresh called exactly once', async () => {
    const getState = vi.fn().mockReturnValue(mockState);
    const onRefresh = vi.fn();
    const app = createServer(getState, onRefresh);

    const res = await request(app).post('/api/v1/refresh');

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('GET / redirects to /api/v1/state', async () => {
    const getState = vi.fn().mockReturnValue(mockState);
    const onRefresh = vi.fn();
    const app = createServer(getState, onRefresh);

    const res = await request(app).get('/');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/api/v1/state');
  });
});
