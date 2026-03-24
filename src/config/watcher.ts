import { watch, type FSWatcher } from 'chokidar';
import { loadWorkflow } from './loader.js';
import type { WorkflowConfig } from './schema.js';

export function createWatcher(
  filePath: string,
  onReload: (config: WorkflowConfig) => void,
  onError: (err: Error) => void,
): FSWatcher {
  const watcher = watch(filePath);

  watcher.on('change', async () => {
    try {
      const { config } = await loadWorkflow(filePath);
      onReload(config);
    } catch (err) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return watcher;
}
