import { describe, test, expect } from 'vitest';
import { mkdir, rm, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createWorkspace } from '../../src/workspace/manager.js';
import { writeMcpConfig } from '../../src/workspace/mcp.js';

const RUN_LIVE = process.env.SYMPHONY_LIVE_TEST === '1';

describe.skipIf(!RUN_LIVE)('live agent integration', () => {
  let tmpDir: string;

  test('workspace creation produces valid directory', async () => {
    tmpDir = path.join(os.tmpdir(), `symphony-live-test-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });

    const workspacePath = await createWorkspace('LIVE-1', tmpDir);
    const stats = await stat(workspacePath);

    expect(stats.isDirectory()).toBe(true);
    expect(path.isAbsolute(workspacePath)).toBe(true);

    await rm(tmpDir, { recursive: true, force: true });
  });

  test('.mcp-symphony.json written with correct structure', async () => {
    tmpDir = path.join(os.tmpdir(), `symphony-live-mcp-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });

    const configPath = await writeMcpConfig(tmpDir, 'test-key', '/path/to/server.js');
    const raw = await readFile(configPath, 'utf-8');
    const parsed = JSON.parse(raw);

    expect(parsed.mcpServers).toBeDefined();
    expect(parsed.mcpServers['symphony-linear']).toBeDefined();
    expect(parsed.mcpServers['symphony-linear'].command).toBe('node');
    expect(parsed.mcpServers['symphony-linear'].env.LINEAR_API_KEY).toBe('test-key');

    await rm(tmpDir, { recursive: true, force: true });
  });

  test.todo('claude subprocess receives prompt on stdin');

  test.todo('state refresh query returns expected shape');
});
