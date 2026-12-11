import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { test, expect } from 'playwright/test';

const port = (globalThis as Record<string, unknown>).__E2E_PORT as number ?? 61001;

test('real MCP client negotiates, discovers tools, and reads resources', async () => {
  const client = new Client(
    { name: 'vibe-ticket-tracker-e2e', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    const tools = await client.listTools();
    expect(tools.tools.map(tool => tool.name)).toContain('vibe_tracker_create_ticket');
    const resources = await client.listResources();
    expect(resources.resources.map(resource => resource.uri)).toContain('vibe://config');
    const config = await client.readResource({ uri: 'vibe://config' });
    expect(config.contents[0].mimeType).toBe('application/json');
    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates).toHaveLength(3);
  } finally {
    await client.close();
  }
});

test('same idempotency key returns the original ticket through MCP', async () => {
  const client = new Client(
    { name: 'vibe-ticket-tracker-idempotency-e2e', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const key = `e2e-${crypto.randomUUID()}`;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const args = { title: 'MCP idempotency test', type: 'issue', description: 'same logical request', idempotency_key: key };
    const first = await client.callTool({ name: 'vibe_tracker_create_ticket', arguments: args });
    const second = await client.callTool({ name: 'vibe_tracker_create_ticket', arguments: args });
    const firstTicket = JSON.parse((first.content[0] as { text: string }).text);
    const secondTicket = JSON.parse((second.content[0] as { text: string }).text);
    expect(secondTicket.id).toBe(firstTicket.id);
  } finally {
    await client.close();
  }
});
