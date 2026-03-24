import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { FSWatcher } from 'chokidar';
import { createWatcher } from '../../../src/config/watcher.js';

const VALID_WORKFLOW = `---
tracker:
  kind: linear
  project_slug: "test-project"
workspace:
  root: /tmp/test-workspaces
---
Hello {{ issue.identifier }}
`;

const INVALID_WORKFLOW = `---
tracker:
  kind: invalid_kind
workspace:
  root: /tmp/test
---
Hello
`;

describe('createWatcher', () => {
  let tmpDir: string;
  let filePath: string;
  let watcher: FSWatcher;

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `symphony-watcher-test-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });
    filePath = path.join(tmpDir, 'WORKFLOW.md');
    await writeFile(filePath, VALID_WORKFLOW);
  });

  afterEach(async () => {
    if (watcher) await watcher.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  test('valid file change triggers onReload with parsed config', async () => {
    const onReload = vi.fn();
    const onError = vi.fn();

    watcher = createWatcher(filePath, onReload, onError);

    // Wait for watcher to be ready
    await new Promise<void>((resolve) => watcher.on('ready', resolve));

    // Trigger change by rewriting valid content
    await writeFile(filePath, VALID_WORKFLOW);

    // Wait for the change event to fire and handler to complete
    await vi.waitFor(() => {
      expect(onReload).toHaveBeenCalledTimes(1);
    }, { timeout: 5000 });

    expect(onReload.mock.calls[0][0].tracker.kind).toBe('linear');
    expect(onError).not.toHaveBeenCalled();
  });

  test('invalid file change triggers onError, onReload NOT called', async () => {
    const onReload = vi.fn();
    const onError = vi.fn();

    watcher = createWatcher(filePath, onReload, onError);

    await new Promise<void>((resolve) => watcher.on('ready', resolve));

    // Write invalid YAML
    await writeFile(filePath, INVALID_WORKFLOW);

    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    }, { timeout: 5000 });

    expect(onReload).not.toHaveBeenCalled();
    expect(onError.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});
