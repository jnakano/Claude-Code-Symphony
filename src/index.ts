import { config as loadEnv } from 'dotenv';
import pino from 'pino';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Load .env.local (then .env as fallback)
loadEnv({ path: '.env.local' });
loadEnv();

import { loadWorkflow } from './config/loader.js';
import { createWatcher } from './config/watcher.js';
import { LinearTracker } from './tracker/linear.js';
import { createWorkspace, destroyWorkspace, runHook } from './workspace/manager.js';
import { writeMcpConfig } from './workspace/mcp.js';
import { spawnAgent } from './agent/runner.js';
import { Orchestrator } from './orchestrator/index.js';
import { TuiController } from './tui/controller.js';
import { createServer } from './server/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]): {
  workflowPath: string;
  port?: number;
  logsRoot?: string;
} {
  const args = argv.slice(2);
  let workflowPath = './WORKFLOW.md';
  let port: number | undefined;
  let logsRoot: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      port = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === '--logs-root' && args[i + 1]) {
      logsRoot = args[i + 1];
      i++;
    } else if (!args[i].startsWith('--')) {
      workflowPath = args[i];
    }
  }

  return { workflowPath, port, logsRoot };
}

async function main() {
  const { workflowPath, port, logsRoot } = parseArgs(process.argv);

  // (1) Load workflow
  const { config, renderPrompt } = await loadWorkflow(workflowPath);

  // (2) Resolve LINEAR_API_KEY
  const apiKey = config.tracker.api_key ?? process.env.LINEAR_API_KEY;
  if (!apiKey) {
    process.stderr.write('LINEAR_API_KEY is required\n');
    process.exit(1);
  }

  // Determine if TUI is active
  const tuiActive = process.stdout.isTTY ?? false;

  // Set up logger — always log to a file, never /dev/null
  const logPath = logsRoot
    ? path.join(logsRoot, 'symphony.log')
    : path.resolve('symphony.log');

  // Rotate log file if it exceeds 50 MB to prevent disk-fill and OS swap storms.
  const LOG_ROTATE_BYTES = 50 * 1024 * 1024;
  try {
    if (fs.statSync(logPath).size > LOG_ROTATE_BYTES) {
      fs.renameSync(logPath, `${logPath}.old`);
    }
  } catch { /* file does not exist yet — nothing to rotate */ }

  const logger = tuiActive
    ? pino(pino.destination({ dest: logPath, sync: false }))
    : pino();

  logger.info({ logPath, tuiActive }, 'Logger initialized');

  // (3) Create tracker
  const tracker = new LinearTracker(apiKey);

  // (4) Create workspace manager
  const workspace = { createWorkspace, destroyWorkspace, runHook, writeMcpConfig };

  // Resolve MCP server path (use .ts source since we run with tsx, not compiled)
  const mcpServerPath = path.resolve(__dirname, 'mcp/linear-graphql-server.ts');

  // (5) Create orchestrator
  const orchestrator = new Orchestrator({
    config,
    tracker,
    workspace,
    spawnAgent,
    logger,
    apiKey,
    mcpServerPath,
    renderPrompt,
  });

  // (6) Start TUI if TTY
  if (tuiActive) {
    const tui = new TuiController(() => orchestrator.getState());
    tui.start();
  }

  // (7) Start HTTP server if --port set
  if (port) {
    const app = createServer(
      () => orchestrator.getState(),
      () => { orchestrator.tick().catch((err) => logger.error({ err: String(err) }, 'Manual refresh tick failed')); },
    );
    app.listen(port, () => {
      logger.info({ port }, 'HTTP server listening');
    });
  }

  // (8) Start orchestrator (runs first tick immediately)
  orchestrator.start();

  // (9) Watch for config changes — capture reference for cleanup on shutdown
  const watcher = createWatcher(
    workflowPath,
    (c) => orchestrator.updateConfig(c),
    (err) => logger.error({ err: String(err) }, 'Config reload failed'),
  );

  // (10) Graceful shutdown: kill all child Claude processes before exit.
  // Without this, spawned `claude` CLI processes become orphans when Node.js
  // exits, accumulating across runs and consuming hundreds of MB each.
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    await orchestrator.stop();
    await watcher.close();
    process.exit(0);
  };
  process.once('SIGINT', () => { shutdown('SIGINT').catch(() => process.exit(1)); });
  process.once('SIGTERM', () => { shutdown('SIGTERM').catch(() => process.exit(1)); });
  // Synchronous fallback for process.exit() calls (e.g. from TUI Ctrl+C handler)
  process.once('exit', () => { orchestrator.killAll(); });

  logger.info({
    project: config.tracker.project_slug,
    active_states: config.tracker.active_states,
    model: config.agent.model,
  }, 'Symphony started');
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err}\n`);
  process.exit(1);
});
