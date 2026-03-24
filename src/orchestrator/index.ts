import type { ChildProcess } from 'node:child_process';
import type { Logger } from 'pino';
import type { WorkflowConfig } from '../config/schema.js';
import type { LinearTracker } from '../tracker/linear.js';
import type { RunningEntry } from '../agent/types.js';
import type { spawnAgent as SpawnAgentFn } from '../agent/runner.js';
import { RetryQueue, type RetryEntry } from './retry.js';
import { dispatchEligible } from './dispatcher.js';
import { reconcile } from './reconciler.js';

export interface WorkspaceManager {
  createWorkspace: (identifier: string, workspaceRoot: string) => Promise<string>;
  destroyWorkspace: (workspacePath: string) => Promise<void>;
  runHook: (hookName: 'after_create' | 'before_agent' | 'after_complete', workspacePath: string, hookScript: string | undefined) => Promise<void>;
  writeMcpConfig: (workspacePath: string, linearApiKey: string, mcpServerPath: string) => Promise<string>;
}

export interface OrchestratorState {
  running: RunningEntry[];
  retryQueue: RetryEntry[];
  totalInputTokens: number;
  totalOutputTokens: number;
  uptimeMs: number;
  lastTickAt: number;
  lastTickError: string | null;
  tickCount: number;
}

export class Orchestrator {
  running = new Map<string, RunningEntry>();
  claimed = new Set<string>();
  retryQueue = new RetryQueue();

  private config: WorkflowConfig;
  private tracker: LinearTracker;
  private workspace: WorkspaceManager;
  private spawnAgentFn: typeof SpawnAgentFn;
  private logger: Logger;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private procs = new Map<string, ChildProcess>();
  private startedAt = Date.now();
  private totalInputTokens = 0;
  private totalOutputTokens = 0;
  private renderPrompt?: (context: Record<string, unknown>) => string;
  private apiKey: string;
  private mcpServerPath: string;
  private lastTickAt = 0;
  private lastTickError: string | null = null;
  private tickCount = 0;

  constructor(deps: {
    config: WorkflowConfig;
    tracker: LinearTracker;
    workspace: WorkspaceManager;
    spawnAgent: typeof SpawnAgentFn;
    logger: Logger;
    apiKey: string;
    mcpServerPath: string;
    renderPrompt?: (context: Record<string, unknown>) => string;
  }) {
    this.config = deps.config;
    this.tracker = deps.tracker;
    this.workspace = deps.workspace;
    this.spawnAgentFn = deps.spawnAgent;
    this.logger = deps.logger;
    this.apiKey = deps.apiKey;
    this.mcpServerPath = deps.mcpServerPath;
    this.renderPrompt = deps.renderPrompt;
  }

  start(): void {
    this.startedAt = Date.now();
    this.logger.info({
      project: this.config.tracker.project_slug,
      poll_interval_ms: this.config.tracker.poll_interval_ms,
      max_concurrent: this.config.agent.max_concurrent_agents,
      model: this.config.agent.model ?? 'default',
    }, 'Orchestrator starting');

    // Run first tick immediately
    this.tick().catch((err) => {
      this.logger.error({ err: String(err) }, 'Initial tick failed');
    });

    this.intervalId = setInterval(() => {
      this.tick().catch((err) => {
        this.logger.error({ err: String(err) }, 'Tick failed');
      });
    }, this.config.tracker.poll_interval_ms);
  }

  async stop(): Promise<void> {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.killAll();
    this.logger.info('Orchestrator stopped');
  }

  /** Synchronous child-process kill — safe to call from process 'exit' handlers. */
  killAll(): void {
    for (const [id, proc] of this.procs) {
      try { proc.kill(); } catch { /* already dead */ }
      this.procs.delete(id);
    }
  }

  async tick(): Promise<void> {
    this.tickCount++;
    this.lastTickAt = Date.now();
    this.lastTickError = null;

    // Memory guard: warn at 1 GB RSS, hard-stop at 3 GB to prevent Mac freeze.
    // Child Claude processes are tracked by the OS separately — this guards the
    // orchestrator process itself (log buffers, running/claimed maps, etc.).
    const { rss } = process.memoryUsage();
    const GB = 1024 ** 3;
    if (rss > 3 * GB) {
      this.logger.error({ rss }, 'RSS exceeded 3 GB — stopping orchestrator to prevent system freeze');
      await this.stop();
      process.exit(1);
    } else if (rss > 1 * GB) {
      this.logger.warn({ rss }, 'RSS exceeded 1 GB — possible memory leak');
    }

    try {
      // Fetch candidates
      this.logger.info({ tick: this.tickCount }, 'Tick: fetching candidates');
      const candidates = await this.tracker.fetchCandidateIssues(
        this.config.tracker.project_slug,
        this.config.tracker.active_states,
      );
      this.logger.info({ tick: this.tickCount, candidates: candidates.length }, 'Tick: candidates fetched');

      // Dispatch eligible
      const eligible = dispatchEligible(candidates, {
        running: this.running,
        claimed: this.claimed,
        config: this.config,
      });
      this.logger.info({
        tick: this.tickCount,
        eligible: eligible.length,
        running: this.running.size,
        claimed: this.claimed.size,
        eligible_ids: eligible.map(i => i.identifier),
      }, 'Tick: dispatch result');

      // Spawn agents for eligible issues
      for (const issue of eligible) {
        this.claimed.add(issue.id);
        const log = this.logger.child({ issue_id: issue.id, issue_identifier: issue.identifier });

        try {
          log.info('Creating workspace');
          const workspacePath = await this.workspace.createWorkspace(
            issue.identifier,
            this.config.workspace.root,
          );
          log.info({ workspacePath }, 'Workspace created');

          log.info('Running after_create hook');
          await this.workspace.runHook('after_create', workspacePath, this.config.hooks.after_create);
          log.info('after_create hook complete');

          log.info('Writing MCP config');
          const mcpConfigPath = await this.workspace.writeMcpConfig(
            workspacePath,
            this.apiKey,
            this.mcpServerPath,
          );
          log.info({ mcpConfigPath }, 'MCP config written');

          const prompt = this.renderPrompt
            ? this.renderPrompt({ issue, attempt: 1 })
            : `Work on ${issue.identifier}: ${issue.title}`;

          await this.workspace.runHook('before_agent', workspacePath, this.config.hooks.before_agent);

          log.info({ model: this.config.agent.model }, 'Spawning agent');
          const { proc, result, entry } = this.spawnAgentFn({
            workspacePath,
            prompt,
            mcpConfigPath,
            issueId: issue.id,
            issueIdentifier: issue.identifier,
            model: this.config.agent.model,
          });

          this.running.set(issue.id, entry);
          this.procs.set(issue.id, proc);
          log.info({ pid: entry.pid }, 'Agent spawned');

          // Handle completion in the background
          result.then(async (agentResult) => {
            this.totalInputTokens += agentResult.totalInputTokens;
            this.totalOutputTokens += agentResult.totalOutputTokens;
            this.running.delete(issue.id);
            this.procs.delete(issue.id);
            // Keep in claimed — don't re-dispatch until state changes in Linear
            // The reconciler or next tick will clear claimed when state changes
            log.info({
              exitCode: agentResult.exitCode,
              sessionId: agentResult.sessionId,
              inputTokens: agentResult.totalInputTokens,
              outputTokens: agentResult.totalOutputTokens,
            }, 'Agent completed — issue stays claimed until state changes in Linear');
            await this.workspace.runHook('after_complete', workspacePath, this.config.hooks.after_complete);
          }).catch((err) => {
            this.running.delete(issue.id);
            this.procs.delete(issue.id);
            // Keep in claimed on failure too — use retry queue instead
            log.error({ err: String(err) }, 'Agent failed — issue stays claimed');
          });
        } catch (err) {
          this.claimed.delete(issue.id);
          log.error({ err: String(err) }, 'Dispatch failed for issue');
        }
      }

      // Reconcile running agents
      if (this.running.size > 0) {
        const reconcileResult = await reconcile(this.running, {
          tracker: this.tracker,
          workspace: this.workspace,
          config: this.config,
        });
        if (reconcileResult.stalled.length || reconcileResult.terminated.length || reconcileResult.stopped.length) {
          this.logger.info({ reconcile: reconcileResult }, 'Tick: reconcile result');
        }

        // Kill child processes that the reconciler flagged or removed from running.
        // Without this, stalled/terminated/stopped Claude CLI processes stay alive
        // indefinitely — each consuming 300-700 MB of RAM.
        for (const id of reconcileResult.stalled) {
          const proc = this.procs.get(id);
          if (proc) { try { proc.kill(); } catch { /* already dead */ } }
          this.procs.delete(id);
          this.running.delete(id);
          this.logger.warn({ issue_id: id }, 'Killed stalled agent');
        }
        for (const id of [...reconcileResult.terminated, ...reconcileResult.stopped]) {
          const proc = this.procs.get(id);
          if (proc) { try { proc.kill(); } catch { /* already dead */ } }
          this.procs.delete(id);
        }
      }

      // Refresh claimed-but-not-running issues to detect state changes
      const claimedNotRunning = Array.from(this.claimed).filter(id => !this.running.has(id));
      if (claimedNotRunning.length > 0) {
        const stateMap = await this.tracker.refreshIssueStates(claimedNotRunning);
        for (const [id, state] of stateMap) {
          const wasState = 'Todo';  // they were in Todo when claimed
          if (state.name !== wasState || state.type === 'completed' || state.type === 'cancelled') {
            this.logger.info({
              issue_id: id,
              old_state: wasState,
              new_state: state.name,
            }, 'Claimed issue state changed — releasing claim');
            this.claimed.delete(id);
          }
        }
      }

      // Dequeue retries
      const retries = this.retryQueue.dequeueReady();
      if (retries.length > 0) {
        this.logger.info({ retries: retries.map(r => r.issueIdentifier) }, 'Tick: retries dequeued');
      }
      for (const retry of retries) {
        this.claimed.delete(retry.issueId);
      }
    } catch (err) {
      this.lastTickError = String(err);
      throw err;
    }
  }

  getState(): OrchestratorState {
    return {
      running: Array.from(this.running.values()),
      retryQueue: this.retryQueue.getAll(),
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens,
      uptimeMs: Date.now() - this.startedAt,
      lastTickAt: this.lastTickAt,
      lastTickError: this.lastTickError,
      tickCount: this.tickCount,
    };
  }

  updateConfig(config: WorkflowConfig): void {
    this.config = config;
    this.logger.info('Config updated via hot-reload');
  }
}
