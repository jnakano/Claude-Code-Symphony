import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { readFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { writeMcpConfig } from '../../../src/workspace/mcp.js';

describe('writeMcpConfig', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `symphony-mcp-test-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  test('writes config and JSON shape matches exactly', async () => {
    const configPath = await writeMcpConfig(tmpDir, 'lin_api_test123', '/path/to/server.js');

    expect(configPath).toBe(path.join(tmpDir, '.mcp-symphony.json'));

    const raw = await readFile(configPath, 'utf-8');
    const parsed = JSON.parse(raw);

    expect(parsed).toEqual({
      mcpServers: {
        'symphony-linear': {
          command: 'npx',
          args: ['tsx', '/path/to/server.js'],
          env: {
            LINEAR_API_KEY: 'lin_api_test123',
            LINEAR_ENDPOINT: 'https://api.linear.app/graphql',
          },
        },
      },
    });
  });

  test('API key value appears exactly once in serialized JSON', async () => {
    const apiKey = 'lin_api_unique_key_xyz';
    const configPath = await writeMcpConfig(tmpDir, apiKey, '/path/to/server.js');

    const raw = await readFile(configPath, 'utf-8');

    // Count occurrences of the API key value in the entire file
    const matches = raw.split(apiKey).length - 1;
    expect(matches).toBe(1);

    // Verify it's inside the env block by parsing
    const parsed = JSON.parse(raw);
    expect(parsed.mcpServers['symphony-linear'].env.LINEAR_API_KEY).toBe(apiKey);
  });
});
