import type { LinearIssue } from '../tracker/types.js';
import type { RunningEntry } from '../agent/types.js';
import type { WorkflowConfig } from '../config/schema.js';
import { hasUnresolvedBlockers } from '../tracker/linear.js';

export interface DispatchContext {
  running: Map<string, RunningEntry>;
  claimed: Set<string>;
  config: WorkflowConfig;
}

export function isEligible(issue: LinearIssue, ctx: DispatchContext): boolean {
  // (1) Required fields defined
  if (!issue.id || !issue.identifier || !issue.title || !issue.state) {
    return false;
  }

  // (2) State is in active_states
  if (!ctx.config.tracker.active_states.includes(issue.state.name)) {
    return false;
  }

  // (3) State is NOT in terminal_states
  if (ctx.config.tracker.terminal_states.includes(issue.state.name)) {
    return false;
  }

  // (4) Not already running or claimed
  if (ctx.running.has(issue.id) || ctx.claimed.has(issue.id)) {
    return false;
  }

  // (5) Under concurrency limit
  if (ctx.running.size >= ctx.config.agent.max_concurrent_agents) {
    return false;
  }

  // (6) If in first active state (Todo), check blockers
  const firstActiveState = ctx.config.tracker.active_states[0];
  if (issue.state.name === firstActiveState && hasUnresolvedBlockers(issue)) {
    return false;
  }

  return true;
}

export function dispatchEligible(
  candidates: LinearIssue[],
  ctx: DispatchContext,
): LinearIssue[] {
  return candidates
    .filter((issue) => isEligible(issue, ctx))
    .sort((a, b) => a.priority - b.priority);
}
