import os from 'node:os';

export function expandPath(raw: string): string {
  let result = raw;

  // Replace ~ at start with homedir
  if (result.startsWith('~')) {
    result = os.homedir() + result.slice(1);
  }

  // Replace $VAR_NAME with process.env.VAR_NAME
  result = result.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, varName: string) => {
    const value = process.env[varName];
    return value !== undefined ? value : `$${varName}`;
  });

  return result;
}
