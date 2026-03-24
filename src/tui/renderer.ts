import type { OrchestratorState } from '../orchestrator/index.js';

const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
const CYAN = '\x1b[36m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';

function formatUptime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen);
}

export function renderState(state: OrchestratorState, terminalWidth?: number, detail?: boolean): string {
  const width = terminalWidth ?? 80;
  const lines: string[] = [];

  // (1) Header
  const uptime = formatUptime(state.uptimeMs);
  lines.push(`${BOLD}${CYAN}Symphony — Claude Code${RESET}  ${DIM}uptime ${uptime}${RESET}`);
  lines.push('─'.repeat(Math.min(width, 80)));

  // (2) Running table
  if (state.running.length === 0) {
    lines.push(`${DIM}No running issues${RESET}`);
  } else {
    lines.push(`${BOLD}Running (${state.running.length}):${RESET}`);
    for (const entry of state.running) {
      const sid = entry.sessionId ? truncate(entry.sessionId, 8) : '--------';
      const tokens = `${formatTokens(entry.inputTokens)}in/${formatTokens(entry.outputTokens)}out`;
      const elapsed = formatUptime(entry.startedAt > 0 ? state.uptimeMs : 0);
      lines.push(`  ${GREEN}${entry.issueIdentifier}${RESET}  sid:${sid}  ${tokens}  ${elapsed}`);

      // Detail mode: show rolling activity window
      if (detail && entry.lastActivity.length > 0) {
        const avail = width - 6;
        for (const line of entry.lastActivity) {
          const display = line.length > avail ? `${line.slice(0, avail - 1)}…` : line;
          lines.push(`    ${DIM}${display}${RESET}`);
        }
      }
    }
  }

  // (3) Retry queue
  if (state.retryQueue.length > 0) {
    lines.push('');
    lines.push(`${BOLD}Retry Queue (${state.retryQueue.length}):${RESET}`);
    for (const entry of state.retryQueue) {
      lines.push(`  ${YELLOW}${entry.issueIdentifier}${RESET}  ${entry.mode}  attempt:${entry.attempt}  retryAt:${entry.retryAt}`);
    }
  }

  // (4) Totals
  lines.push('');
  lines.push(`${DIM}Tokens: ${formatTokens(state.totalInputTokens)} in / ${formatTokens(state.totalOutputTokens)} out${RESET}`);

  // (5) Debug info
  lines.push('');
  const RED = '\x1b[31m';
  const lastTick = state.lastTickAt > 0
    ? `${Math.round((Date.now() - state.lastTickAt) / 1000)}s ago`
    : 'never';
  lines.push(`${DIM}Ticks: ${state.tickCount}  Last: ${lastTick}${RESET}`);
  if (state.lastTickError) {
    lines.push(`${RED}Last error: ${state.lastTickError}${RESET}`);
  }
  const detailHint = detail ? '[d] detail (on)' : '[d] detail';
  lines.push(`${DIM}${detailHint}  Logs: tail -f symphony.log${RESET}`);

  return lines.join('\n') + '\n';
}
