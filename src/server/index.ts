import express from 'express';
import type { OrchestratorState } from '../orchestrator/index.js';

export function createServer(
  getState: () => OrchestratorState,
  onRefresh: () => void,
): express.Application {
  const app = express();

  app.get('/', (_req, res) => {
    res.redirect(302, '/api/v1/state');
  });

  app.get('/api/v1/state', (_req, res) => {
    res.status(200).json(getState());
  });

  app.get('/api/v1/:issue_identifier', (req, res) => {
    const state = getState();
    const entry = state.running.find(
      (e) => e.issueIdentifier === req.params.issue_identifier,
    );

    if (entry) {
      res.status(200).json(entry);
    } else {
      res.status(404).json({ error: 'not found' });
    }
  });

  app.post('/api/v1/refresh', (_req, res) => {
    onRefresh();
    res.status(202).json({ accepted: true });
  });

  return app;
}
