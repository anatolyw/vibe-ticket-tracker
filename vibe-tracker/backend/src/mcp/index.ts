import { Router, Request, Response, NextFunction } from 'express';
import { createMcpHandler, McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import {
  getAllTickets,
  getTicket,
  getTicketSummaries,
  createTicket,
  updateTicket,
  deleteTicket,
  VibeTrackerConfig,
  TicketFrontmatter,
  getDocRoot,
} from '../storage/ticket.js';
import { VIBE_TRACKER_VERSION } from '../version.js';

function jsonResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const isExpected = /(?:required|not found|Invalid type|No fields to update|Idempotency key|already in progress)/i.test(message);
  return {
    content: [{
      type: 'text' as const,
      text: isExpected ? message : 'Ticket operation failed due to an internal server error.',
    }],
    isError: true,
  };
}

function createServer(config: VibeTrackerConfig, baseDir: string): McpServer {
  const docRoot = getDocRoot(config, baseDir);
  const server = new McpServer({
    name: 'vibe-ticket-tracker',
    version: VIBE_TRACKER_VERSION,
  });

  server.registerTool(
    'vibe_tracker_create_ticket',
    {
      title: 'Create ticket',
      description: 'Create a ticket. Always provide a stable idempotency_key and reuse it when retrying the same logical request.',
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        type: z.enum(config.VIBE_TRACKER_TICKET_TYPE_OPTIONS as [string, ...string[]]).optional(),
        description: z.string().optional(),
        idempotency_key: z.string().trim().min(1).max(200).optional(),
      }),
    },
    async ({ title, type, description, idempotency_key }) => {
      try {
        const ticket = createTicket(config, docRoot, title.trim(), type ?? config.VIBE_TRACKER_TICKET_TYPE_OPTIONS[0], description ?? '', idempotency_key);
        if (!ticket || 'error' in ticket) throw new Error(ticket && 'error' in ticket ? ticket.error : 'Failed to create ticket');
        return jsonResult(ticket);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'vibe_tracker_update_ticket',
    {
      title: 'Update ticket',
      description: 'Update an existing ticket by ID.',
      inputSchema: z.object({
        ticket_id: z.string().min(1),
        title: z.string().optional(),
        type: z.string().optional(),
        status: z.enum(['open', 'closed']).optional(),
        body: z.string().optional(),
      }),
    },
    async ({ ticket_id, ...args }) => {
      try {
        const updates: Partial<TicketFrontmatter & { body?: string }> = {};
        if (args.title !== undefined) updates.title = args.title;
        if (args.type !== undefined) updates.type = args.type;
        if (args.status !== undefined) updates.status = args.status;
        if (args.body !== undefined) updates.body = args.body;
        if (!Object.keys(updates).length) throw new Error('No fields to update');
        const ticket = updateTicket(config, docRoot, ticket_id, updates);
        if (!ticket || 'error' in ticket) throw new Error(ticket && 'error' in ticket ? ticket.error : 'Failed to update ticket');
        return jsonResult(ticket);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'vibe_tracker_delete_ticket',
    { title: 'Delete ticket', description: 'Permanently delete a ticket by ID.', inputSchema: z.object({ ticket_id: z.string().min(1) }) },
    async ({ ticket_id }) => {
      try {
        if (!deleteTicket(config, docRoot, ticket_id)) throw new Error(`Ticket "${ticket_id}" not found`);
        return jsonResult({ success: true, id: ticket_id });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'vibe_tracker_list_tickets',
    {
      title: 'List tickets',
      description: 'List tickets with optional status and type filters.',
      annotations: { readOnlyHint: true },
      inputSchema: z.object({
        status: z.enum(['open', 'closed']).optional(),
        type: z.enum(config.VIBE_TRACKER_TICKET_TYPE_OPTIONS as [string, ...string[]]).optional(),
        limit: z.number().int().min(0).max(500).optional(),
        offset: z.number().int().min(0).optional(),
        sort_by: z.enum(['created', 'updated', 'title']).optional(),
        sort_order: z.enum(['asc', 'desc']).optional(),
      }),
    },
    async ({ status, type, limit = 50, offset = 0, sort_by = 'updated', sort_order = 'desc' }) => {
      try {
        let tickets = getAllTickets(config, docRoot);
        if (status) tickets = tickets.filter(ticket => ticket.status === status);
        if (type) tickets = tickets.filter(ticket => ticket.type === type);
        const direction = sort_order === 'asc' ? 1 : -1;
        tickets.sort((a, b) => sort_by === 'title'
          ? direction * a.title.localeCompare(b.title)
          : direction * (new Date(a[sort_by]).getTime() - new Date(b[sort_by]).getTime()));
        return jsonResult({ tickets: tickets.slice(offset, offset + limit), total: tickets.length });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'vibe_tracker_get_ticket',
    {
      title: 'Get ticket',
      description: 'Get a ticket by ID.',
      annotations: { readOnlyHint: true },
      inputSchema: z.object({ ticket_id: z.string().min(1) }),
    },
    async ({ ticket_id }) => {
      try {
        const ticket = getTicket(config, docRoot, ticket_id);
        if (!ticket) throw new Error(`Ticket "${ticket_id}" not found`);
        return jsonResult(ticket);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerResource('config', 'vibe://config', { title: 'Tracker configuration', mimeType: 'application/json' }, async uri =>
    ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(config, null, 2) }] }));
  server.registerResource('tickets', 'vibe://tickets/', { title: 'Ticket index', mimeType: 'application/json' }, async uri =>
    ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(getTicketSummaries(config, docRoot), null, 2) }] }));
  const registerTicketResource = (variant: 'rendered' | 'raw' | 'metadata', uriTemplate: string) => {
    server.registerResource(
      `ticket-${variant}`,
      new ResourceTemplate(uriTemplate, { list: undefined }),
      { title: variant === 'rendered' ? 'Ticket' : `Ticket ${variant}`, mimeType: variant === 'metadata' ? 'application/json' : 'text/markdown' },
      async (uri, variables) => {
      const id = String(variables.id ?? '');
      const ticket = getTicket(config, docRoot, id);
      if (!ticket) throw new Error(`Ticket "${id}" not found`);
      const mimeType = variant === 'metadata' ? 'application/json' : 'text/markdown';
      const text = variant === 'raw'
        ? ticket.body.raw
        : variant === 'metadata'
          ? JSON.stringify({ id: ticket.id, title: ticket.title, type: ticket.type, status: ticket.status, created: ticket.created, updated: ticket.updated }, null, 2)
          : ticket.body.html;
      return { contents: [{ uri: uri.href, mimeType, text }] };
      },
    );
  };
  registerTicketResource('rendered', 'vibe://tickets/{id}');
  registerTicketResource('raw', 'vibe://tickets/{id}/raw');
  registerTicketResource('metadata', 'vibe://tickets/{id}/metadata');
  return server;
}

export function createMCPEndpoint(config: VibeTrackerConfig, baseDir: string): Router {
  const router = Router();
  const handler = toNodeHandler(createMcpHandler(() => createServer(config, baseDir)));
  router.all('/', (req: Request, res: Response, next: NextFunction) => {
    void handler(req, res, req.body).catch(next);
  });
  return router;
}
