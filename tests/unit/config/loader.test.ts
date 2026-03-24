import { describe, test, expect } from 'vitest';
import path from 'node:path';
import { loadWorkflow } from '../../../src/config/loader.js';

const FIXTURE_PATH = path.resolve(__dirname, '../../fixtures/sample-workflow.md');

describe('loadWorkflow', () => {
  test('parses sample WORKFLOW.md with valid front-matter', async () => {
    const { config } = await loadWorkflow(FIXTURE_PATH);
    expect(config.tracker.kind).toBe('linear');
    expect(config.tracker.project_slug).toBe('test-project');
    expect(config.tracker.active_states).toEqual(['Todo', 'In Progress', 'Merging', 'Rework']);
  });

  test('renders prompt with Rework state containing "DO NOT close the PR"', async () => {
    const { renderPrompt } = await loadWorkflow(FIXTURE_PATH);
    const output = renderPrompt({
      issue: { state: { name: 'Rework' }, identifier: 'TEST-1', title: 'Fix bug' },
      attempt: 1,
    });
    expect(output).toContain('DO NOT close the PR');
  });

  test('renders prompt with Todo state containing implementation instructions', async () => {
    const { renderPrompt } = await loadWorkflow(FIXTURE_PATH);
    const output = renderPrompt({
      issue: { state: { name: 'Todo' }, identifier: 'TEST-2', title: 'New feature' },
      attempt: 1,
    });
    expect(output).toContain('Implement the feature from scratch');
    expect(output).not.toContain('DO NOT close the PR');
  });
});
