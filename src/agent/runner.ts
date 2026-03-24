import { spawn, type ChildProcess } from 'node:child_process';
import type { StreamEvent, RunningEntry, AgentResult } from './types.js';

const MAX_ACTIVITY = 8;

// Keys checked in order when picking the primary display arg for a tool call
const PRIMARY_KEYS = ['file_path', 'pattern', 'command', 'path', 'query', 'prompt'];

function toolPrimaryArg(input: Record<string, unknown>): string {
  for (const key of PRIMARY_KEYS) {
    const v = input[key];
    if (typeof v === 'string' && v) return v;
  }
  for (const v of Object.values(input)) {
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

function pushActivity(entry: RunningEntry, line: string): void {
  entry.lastActivity.push(line);
  if (entry.lastActivity.length > MAX_ACTIVITY) entry.lastActivity.shift();
}

type ContentBlock = {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: Record<string, unknown>;
};

type AssistantMessage = {
  content?: ContentBlock[];
  usage?: { input_tokens?: number; output_tokens?: number };
};

function handleAssistantEvent(event: StreamEvent, entry: RunningEntry): void {
  const msg = event.message as AssistantMessage | undefined;
  if (!msg) return;

  // Per-turn token accumulation for live display
  if (msg.usage) {
    entry.inputTokens += msg.usage.input_tokens ?? 0;
    entry.outputTokens += msg.usage.output_tokens ?? 0;
  }

  if (!Array.isArray(msg.content)) return;

  for (const block of msg.content) {
    if (block.type === 'text' && block.text) {
      const firstLine = block.text.trim().split('\n')[0].slice(0, 120);
      if (firstLine) pushActivity(entry, firstLine);
    } else if (block.type === 'thinking' && block.thinking) {
      const firstLine = block.thinking.trim().split('\n')[0].slice(0, 120);
      if (firstLine) pushActivity(entry, `~ ${firstLine}`);
    } else if (block.type === 'tool_use' && block.name) {
      const arg = block.input ? toolPrimaryArg(block.input) : '';
      const suffix = arg ? ` ${arg.slice(0, 60)}` : '';
      pushActivity(entry, `▶ ${block.name}${suffix}`);
    }
  }
}

export function buildArgs(mcpConfigPath: string, sessionId?: string, model?: string): string[] {
  const args = [
    '--print',
    '--verbose',
    '--output-format',
    'stream-json',
    '--dangerously-skip-permissions',
    '--mcp-config',
    mcpConfigPath,
  ];

  if (model) {
    args.push('--model', model);
  }

  if (sessionId !== undefined) {
    args.push('--resume', sessionId);
  }

  return args;
}

export function handleStreamEvent(event: StreamEvent, entry: RunningEntry): void {
  switch (event.type) {
    case 'system':
      entry.sessionId = event.session_id as string;
      break;
    case 'assistant':
      entry.lastEventAt = Date.now();
      handleAssistantEvent(event, entry);
      break;
    case 'result': {
      // Result event carries the authoritative session total — set (not add) to avoid double-counting
      const usage = event.usage as { input_tokens?: number; output_tokens?: number } | undefined;
      if (usage) {
        entry.inputTokens = usage.input_tokens ?? entry.inputTokens;
        entry.outputTokens = usage.output_tokens ?? entry.outputTokens;
      }
      break;
    }
    case 'error':
      throw 'agent_error';
  }
}

export function spawnAgent(opts: {
  workspacePath: string;
  prompt: string;
  mcpConfigPath: string;
  issueId: string;
  issueIdentifier: string;
  sessionId?: string;
  command?: string;
  model?: string;
}): { proc: ChildProcess; result: Promise<AgentResult>; entry: RunningEntry } {
  const command = opts.command ?? 'claude';
  const args = buildArgs(opts.mcpConfigPath, opts.sessionId, opts.model);

  const proc = spawn(command, args, {
    cwd: opts.workspacePath,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // Write prompt to stdin — NEVER as positional arg
  proc.stdin!.write(opts.prompt);
  proc.stdin!.end();

  // Drain stderr. Without this the 64 KB macOS pipe buffer fills when Claude
  // writes error output, blocking the child process so 'close' never fires,
  // the result Promise never resolves, and the entry leaks in running/procs.
  proc.stderr!.resume();

  const entry: RunningEntry = {
    issueId: opts.issueId,
    issueIdentifier: opts.issueIdentifier,
    pid: proc.pid ?? 0,
    startedAt: Date.now(),
    lastEventAt: Date.now(),
    inputTokens: 0,
    outputTokens: 0,
    lastActivity: [],
  };

  const result = new Promise<AgentResult>((resolve, reject) => {
    let buffer = '';

    proc.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop()!; // Keep incomplete line in buffer

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line) as StreamEvent;
          handleStreamEvent(event, entry);
        } catch {
          // Skip malformed lines silently
        }
      }
    });

    proc.on('close', (code) => {
      // Process remaining buffer
      if (buffer.trim()) {
        try {
          const event = JSON.parse(buffer) as StreamEvent;
          handleStreamEvent(event, entry);
        } catch {
          // Skip malformed
        }
      }

      resolve({
        exitCode: code ?? 1,
        sessionId: entry.sessionId,
        totalInputTokens: entry.inputTokens,
        totalOutputTokens: entry.outputTokens,
      });
    });

    proc.on('error', (err) => {
      reject(err);
    });
  });

  return { proc, result, entry };
}
