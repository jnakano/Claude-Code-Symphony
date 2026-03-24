import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const server = new Server(
  { name: 'symphony-linear', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'linear_graphql',
      description: 'Execute a GraphQL query against the Linear API',
      inputSchema: {
        type: 'object' as const,
        properties: {
          query: { type: 'string', description: 'GraphQL query string' },
          variables: { type: 'object', description: 'Optional GraphQL variables' },
        },
        required: ['query'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== 'linear_graphql') {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Unknown tool: ${request.params.name}` }) }],
    };
  }

  const args = request.params.arguments as { query?: string; variables?: Record<string, unknown> } | undefined;
  const query = args?.query;
  const variables = args?.variables;

  // Validate query
  if (!query || typeof query !== 'string' || query.trim() === '') {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'query must be a non-empty string' }) }],
    };
  }

  // Validate variables
  if (variables !== undefined && (typeof variables !== 'object' || variables === null || Array.isArray(variables))) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'variables must be a plain object or undefined' }) }],
    };
  }

  // Check API key
  const apiKey = process.env.LINEAR_API_KEY;
  if (!apiKey) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'LINEAR_API_KEY is not set' }) }],
    };
  }

  const endpoint = process.env.LINEAR_ENDPOINT ?? 'https://api.linear.app/graphql';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });

    const json = (await response.json()) as { data?: unknown; errors?: unknown[] };

    if (json.errors && Array.isArray(json.errors) && json.errors.length > 0) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, errors: json.errors, data: json.data }) }],
      };
    }

    return {
      content: [{ type: 'text', text: JSON.stringify({ success: true, data: json.data }) }],
    };
  } catch (err) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: false, error: String(err) }) }],
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`MCP server error: ${err}\n`);
  process.exit(1);
});
