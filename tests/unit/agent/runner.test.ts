import { describe, test, expect, vi, afterEach } from 'vitest';
import { EventEmitter, Readable, Writable } from 'node:stream';
import { buildArgs, handleStreamEvent, spawnAgent } from '../../../src/agent/runner.js';
import type { RunningEntry, StreamEvent } from '../../../src/agent/types.js';

// Mock child_process
vi.mock('node:child_process', () => {
  return {
    spawn: vi.fn(),
  };
});

import { spawn } from 'node:child_process';

const mockedSpawn = vi.mocked(spawn);

function makeEntry(): RunningEntry {
  return {
    issueId: 'i1',
    issueIdentifier: 'TEST-1',
    pid: 123,
    startedAt: Date.now(),
    lastEventAt: Date.now(),
    inputTokens: 0,
    outputTokens: 0,
    lastActivity: [],
  };
}

function createMockProcess() {
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  vi.spyOn(stdin, 'write');
  vi.spyOn(stdin, 'end');

  const stdout = new Readable({ read() {} });
  const stderr = new Readable({ read() {} });

  const proc = new EventEmitter() as ReturnType<typeof spawn>;
  Object.assign(proc, { stdin, stdout, stderr, pid: 42 });

  return proc;
}

describe('buildArgs', () => {
  test('includes --verbose at index 1', () => {
    const args = buildArgs('/path/to/mcp.json');
    expect(args[1]).toBe('--verbose');
  });

  test('includes all required flags', () => {
    const args = buildArgs('/path/to/mcp.json');
    expect(args).toEqual([
      '--print',
      '--verbose',
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--mcp-config',
      '/path/to/mcp.json',
    ]);
  });

  test('with sessionId ends with --resume sess-1', () => {
    const args = buildArgs('/path/to/mcp.json', 'sess-1');
    expect(args.slice(-2)).toEqual(['--resume', 'sess-1']);
  });
});

describe('handleStreamEvent', () => {
  test('system event sets sessionId from event.session_id', () => {
    const entry = makeEntry();
    const event: StreamEvent = { type: 'system', session_id: 's1' };
    handleStreamEvent(event, entry);
    expect(entry.sessionId).toBe('s1');
  });

  test('assistant event updates lastEventAt', () => {
    const entry = makeEntry();
    const before = entry.lastEventAt;
    const event: StreamEvent = { type: 'assistant' };
    handleStreamEvent(event, entry);
    expect(entry.lastEventAt).toBeGreaterThanOrEqual(before);
  });

  test('assistant event with message.usage accumulates tokens live', () => {
    const entry = makeEntry();
    const event: StreamEvent = {
      type: 'assistant',
      message: { usage: { input_tokens: 40, output_tokens: 200 } },
    };
    handleStreamEvent(event, entry);
    expect(entry.inputTokens).toBe(40);
    expect(entry.outputTokens).toBe(200);
  });

  test('result event sets tokens to authoritative total (not additive)', () => {
    const entry = makeEntry();
    // Simulate tokens accumulated from assistant events during the run
    entry.inputTokens = 35;
    entry.outputTokens = 180;
    const event: StreamEvent = {
      type: 'result',
      usage: { input_tokens: 100, output_tokens: 50 },
    };
    handleStreamEvent(event, entry);
    // Should SET to result value, not add on top of accumulated
    expect(entry.inputTokens).toBe(100);
    expect(entry.outputTokens).toBe(50);
  });

  test('error event throws agent_error', () => {
    const entry = makeEntry();
    const event: StreamEvent = { type: 'error' };
    expect(() => handleStreamEvent(event, entry)).toThrow('agent_error');
  });

  test('assistant event with text block populates lastActivity', () => {
    const entry = makeEntry();
    const event: StreamEvent = {
      type: 'assistant',
      message: {
        content: [{ type: 'text', text: 'Analyzing the codebase...\nMore detail here.' }],
      },
    };
    handleStreamEvent(event, entry);
    expect(entry.lastActivity).toHaveLength(1);
    expect(entry.lastActivity[0]).toBe('Analyzing the codebase...');
  });

  test('assistant event with tool_use block populates lastActivity with primary arg', () => {
    const entry = makeEntry();
    const event: StreamEvent = {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/index.ts' } }],
      },
    };
    handleStreamEvent(event, entry);
    expect(entry.lastActivity[0]).toBe('▶ Read src/index.ts');
  });

  test('assistant event with thinking block prefixes with ~', () => {
    const entry = makeEntry();
    const event: StreamEvent = {
      type: 'assistant',
      message: {
        content: [{ type: 'thinking', thinking: 'Let me consider the approach.\nSecond line.' }],
      },
    };
    handleStreamEvent(event, entry);
    expect(entry.lastActivity[0]).toMatch(/^~ Let me consider/);
  });

  test('lastActivity is capped at 8 items', () => {
    const entry = makeEntry();
    for (let i = 0; i < 10; i++) {
      handleStreamEvent({
        type: 'assistant',
        message: { content: [{ type: 'text', text: `Step ${i}` }] },
      }, entry);
    }
    expect(entry.lastActivity).toHaveLength(8);
    expect(entry.lastActivity[7]).toBe('Step 9');
  });
});

describe('spawnAgent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('writes prompt to stdin and calls stdin.end', () => {
    const mockProc = createMockProcess();
    mockedSpawn.mockReturnValue(mockProc as ReturnType<typeof spawn>);

    const prompt = 'Implement the feature for TEST-1';
    spawnAgent({
      workspacePath: '/tmp/ws',
      prompt,
      mcpConfigPath: '/tmp/mcp.json',
      issueId: 'i1',
      issueIdentifier: 'TEST-1',
    });

    expect(mockProc.stdin!.write).toHaveBeenCalledWith(prompt);
    expect(mockProc.stdin!.end).toHaveBeenCalled();
  });

  test('prompt does NOT appear in spawn args array', () => {
    const mockProc = createMockProcess();
    mockedSpawn.mockReturnValue(mockProc as ReturnType<typeof spawn>);

    const prompt = 'Implement the feature for TEST-1';
    spawnAgent({
      workspacePath: '/tmp/ws',
      prompt,
      mcpConfigPath: '/tmp/mcp.json',
      issueId: 'i1',
      issueIdentifier: 'TEST-1',
    });

    const spawnArgs = mockedSpawn.mock.calls[0];
    const argsArray = spawnArgs[1] as string[];
    expect(argsArray).not.toContain(prompt);
  });

  test('piping system event to stdout sets entry.sessionId', async () => {
    const mockProc = createMockProcess();
    mockedSpawn.mockReturnValue(mockProc as ReturnType<typeof spawn>);

    const { result } = spawnAgent({
      workspacePath: '/tmp/ws',
      prompt: 'test',
      mcpConfigPath: '/tmp/mcp.json',
      issueId: 'i1',
      issueIdentifier: 'TEST-1',
    });

    // Push a system event to stdout
    mockProc.stdout!.push('{"type":"system","session_id":"s1"}\n');

    // Allow the data event handler to process before closing
    await new Promise((r) => setTimeout(r, 10));

    mockProc.stdout!.push(null);
    mockProc.emit('close', 0);

    const agentResult = await result;
    expect(agentResult.sessionId).toBe('s1');
    expect(agentResult.exitCode).toBe(0);
  });
});
