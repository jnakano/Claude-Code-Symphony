import { mkdir, rm } from 'node:fs/promises';
import { exec as execCb } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const exec = promisify(execCb);

export function sanitizeIdentifier(identifier: string): string {
  return identifier.replace(/[^A-Za-z0-9._-]/g, '_');
}

export async function createWorkspace(
  identifier: string,
  workspaceRoot: string,
): Promise<string> {
  // Reject traversal patterns in the raw identifier before sanitization
  if (identifier.includes('..')) {
    throw new Error('workspace_create_failed: path traversal detected');
  }

  const sanitized = sanitizeIdentifier(identifier);
  const workspacePath = path.resolve(workspaceRoot, sanitized);

  // Defense-in-depth: resolved path must be under workspaceRoot
  const resolvedRoot = path.resolve(workspaceRoot);
  if (!workspacePath.startsWith(resolvedRoot + path.sep) && workspacePath !== resolvedRoot) {
    throw new Error('workspace_create_failed: path traversal detected');
  }

  await mkdir(workspacePath, { recursive: true });
  return workspacePath;
}

export async function destroyWorkspace(workspacePath: string): Promise<void> {
  await rm(workspacePath, { recursive: true, force: true });
}

export async function runHook(
  hookName: 'after_create' | 'before_agent' | 'after_complete',
  workspacePath: string,
  hookScript: string | undefined,
): Promise<void> {
  if (hookScript === undefined) {
    return;
  }
  await exec(hookScript, { cwd: workspacePath });
}
