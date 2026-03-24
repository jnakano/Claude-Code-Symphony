import type { RunningEntry } from '../agent/types.js';
import type { LinearTracker } from '../tracker/linear.js';
import type { WorkflowConfig } from '../config/schema.js';

export interface ReconcileResult {
  stalled: string[];
  terminated: string[];
  updated: string[];
  stopped: string[];
}

export function isStalled(entry: RunningEntry, stallTimeoutMs: number): boolean {
  return Date.now() - entry.lastEventAt > stallTimeoutMs;
}

export async function reconcile(
  running: Map<string, RunningEntry>,
  deps: {
    tracker: LinearTracker;
    workspace: { destroyWorkspace: (path: string) => Promise<void> };
    config: WorkflowConfig;
  },
): Promise<ReconcileResult> {
  const result: ReconcileResult = { stalled: [], terminated: [], updated: [], stopped: [] };

  if (running.size === 0) return result;

  // (1) Flag stalled entries
  for (const [id, entry] of running) {
    if (isStalled(entry, deps.config.agent.stall_timeout_ms)) {
      result.stalled.push(id);
    }
  }

  // (2) Refresh issue states from tracker
  const ids = Array.from(running.keys());
  const stateMap = await deps.tracker.refreshIssueStates(ids);

  // (3) Process each refreshed state
  for (const [id, state] of stateMap) {
    if (state.type === 'completed' || state.type === 'cancelled') {
      // Terminal → destroy workspace and remove from running
      await deps.workspace.destroyWorkspace(id);
      running.delete(id);
      result.terminated.push(id);
    } else if (deps.config.tracker.active_states.includes(state.name)) {
      // Active → update snapshot
      result.updated.push(id);
    } else {
      // Other → remove from running, do NOT destroy workspace
      running.delete(id);
      result.stopped.push(id);
    }
  }

  return result;
}
