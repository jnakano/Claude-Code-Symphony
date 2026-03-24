import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

// We test the tool handler logic by creating a fresh server with the same handlers.
// This avoids importing the actual server file (which starts the transport).

function createTestServer() {
  const server = new Server(
    { name: 'symphony-linear-test', version: '1.0.0' },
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

    if (!query || typeof query !== 'string' || query.trim() === '') {
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'query must be a non-empty string' }) }],
      };
    }

    if (variables !== undefined && (typeof variables !== 'object' || variables === null || Array.isArray(variables))) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'variables must be a plain object or undefined' }) }],
      };
    }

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
          Authorization: `Bearer ${apiKey}`,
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

  return server;
}

// Helper to call the tool handler directly
async function callTool(server: Server, args: Record<string, unknown>) {
  // Access the request handler by simulating the call
  const handler = (server as any)._requestHandlers?.get('tools/call');
  if (!handler) throw new Error('No tools/call handler');
  const result = await handler({
    method: 'tools/call',
    params: { name: 'linear_graphql', arguments: args },
  });
  return JSON.parse((result as any).content[0].text);
}

describe('linear_graphql MCP tool', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.LINEAR_API_KEY = 'test-api-key';
    process.env.LINEAR_ENDPOINT = 'https://mock.linear.app/graphql';
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  test('valid query returns { success: true, data }', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { viewer: { id: '123' } } })),
    );

    const server = createTestServer();
    const result = await callTool(server, { query: '{ viewer { id } }' });

    expect(result).toEqual({ success: true, data: { viewer: { id: '123' } } });
  });

  test('query with GraphQL errors returns { success: false, errors }', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        data: null,
        errors: [{ message: 'Field not found' }],
      })),
    );

    const server = createTestServer();
    const result = await callTool(server, { query: '{ bad }' });

    expect(result.success).toBe(false);
    expect(result.errors).toEqual([{ message: 'Field not found' }]);
  });

  test('empty string as query returns { success: false, error }', async () => {
    const server = createTestServer();
    const result = await callTool(server, { query: '' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('query must be');
  });

  test('missing LINEAR_API_KEY returns { success: false, error }', async () => {
    delete process.env.LINEAR_API_KEY;

    const server = createTestServer();
    const result = await callTool(server, { query: '{ viewer { id } }' });

    expect(result.success).toBe(false);
    expect(result.error).toContain('LINEAR_API_KEY');
  });
});
