import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { sanitizeIdentifier, createWorkspace, runHook } from '../../../src/workspace/manager.js';

describe('sanitizeIdentifier', () => {
  test('FOO/bar#123 returns FOO_bar_123', () => {
    expect(sanitizeIdentifier('FOO/bar#123')).toBe('FOO_bar_123');
  });

  test('preserves valid characters', () => {
    expect(sanitizeIdentifier('valid-name_1.0')).toBe('valid-name_1.0');
  });
});

describe('createWorkspace', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `symphony-ws-test-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  test('creates directory and returns absolute path', async () => {
    const result = await createWorkspace('TEST-123', tmpDir);
    expect(path.isAbsolute(result)).toBe(true);
    expect(result).toContain('TEST-123');
  });

  test('../../etc in identifier throws', async () => {
    await expect(createWorkspace('../../etc', tmpDir)).rejects.toThrow(
      'workspace_create_failed',
    );
  });
});

describe('runHook', () => {
  test('undefined script resolves without exec call', async () => {
    // Should resolve without throwing or executing anything
    await expect(runHook('after_create', '/tmp', undefined)).resolves.toBeUndefined();
  });
});
