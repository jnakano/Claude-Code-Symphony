import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function writeMcpConfig(
  workspacePath: string,
  linearApiKey: string,
  mcpServerPath: string,
): Promise<string> {
  const configPath = path.join(workspacePath, '.mcp-symphony.json');

  const config = {
    mcpServers: {
      'symphony-linear': {
        command: 'npx',
        args: ['tsx', mcpServerPath],
        env: {
          LINEAR_API_KEY: linearApiKey,
          LINEAR_ENDPOINT: 'https://api.linear.app/graphql',
        },
      },
    },
  };

  await writeFile(configPath, JSON.stringify(config, null, 2));
  return configPath;
}
