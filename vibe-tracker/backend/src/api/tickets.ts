import { Router, Request, Response, NextFunction } from 'express';
import { readFileSync } from 'node:fs';
import {
  getAllTickets,
  getTicket,
  getTicketSummaries,
  createTicket,
  updateTicket,
  deleteTicket,
  findTicketFile,
  VibeTrackerConfig,
  TicketFrontmatter,
  getDocRoot,
} from '../storage/ticket.js';
import { normalizeTicketType } from '../storage/config.js';

export function createTicketRouter(config: VibeTrackerConfig, baseDir: string): Router {
  const router = Router();
  const docRoot = getDocRoot(config, baseDir);

  // GET /api/tickets
  router.get('/', (req: Request, res: Response) => {
    const { status, type, search, sort = 'updated', order = 'desc', limit = 50, offset = 0 } = req.query;

    let tickets = getAllTickets(config, docRoot);

    // Filter by status
    if (status && typeof status === 'string') {
      tickets = tickets.filter(t => t.status === status);
    }

    // Filter by type
    if (type && typeof type === 'string') {
      tickets = tickets.filter(t => t.type === type);
    }

    // Search
    if (search && typeof search === 'string' && search) {
      const q = search.toLowerCase();
      tickets = tickets.filter(t =>
        t.title.toLowerCase().includes(q) ||
        t.body.raw.toLowerCase().includes(q)
      );
    }

    // Sort
    tickets.sort((a, b) => {
      const dir = order === 'asc' ? 1 : -1;
      if (sort === 'title') return dir * a.title.localeCompare(b.title);
      return dir * (new Date(a.updated).getTime() - new Date(b.updated).getTime());
    });

    // Paginate
    const total = tickets.length;
    const sliced = tickets.slice(Number(offset), Number(offset) + Number(limit));

    res.json({
      tickets: sliced,
      pagination: {
        total,
        limit: Number(limit),
        offset: Number(offset),
        hasMore: Number(offset) + Number(limit) < total,
      },
    });
  });

  // GET /api/tickets/types — list all configured ticket types
  router.get('/types', (req: Request, res: Response) => {
    res.json(config.VIBE_TRACKER_TICKET_TYPE_OPTIONS);
  });

  // GET /api/tickets/summaries
  router.get('/summaries', (req: Request, res: Response) => {
    const summaries = getTicketSummaries(config, docRoot);
    res.json(summaries);
  });

  // GET /api/tickets/:id
  router.get('/:id', (req: Request, res: Response) => {
    const ticket = getTicket(config, docRoot, req.params.id as string);
    if (!ticket) {
      res.status(404).json({ error: `Ticket "${req.params.id}" not found` });
      return;
    }
    res.json(ticket);
  });

  // GET /api/tickets/:id/raw
  router.get('/:id/raw', (req: Request, res: Response) => {
    const filePath = findTicketFile(config, docRoot, req.params.id as string);
    if (!filePath) {
      res.status(404).json({ error: `Ticket "${req.params.id}" not found` });
      return;
    }
    const raw = readFileSync(filePath, 'utf-8');
    res.set('Content-Type', 'text/markdown');
    res.send(raw);
  });

  // POST /api/tickets
  router.post('/', (req: Request, res: Response) => {
    const { title, type, description } = req.body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Title is required' });
      return;
    }
    const resolvedType = type ? normalizeTicketType(type as string) : normalizeTicketType(config.VIBE_TRACKER_TICKET_TYPE_OPTIONS[0]);
    const idempotencyKey = req.get('Idempotency-Key') ?? req.body.idempotency_key;
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 200)) {
      res.status(400).json({ error: 'Idempotency-Key must be a string no longer than 200 characters' });
      return;
    }
    const result = createTicket(config, docRoot, title.trim(), resolvedType, description || '', idempotencyKey);
    if (result === null) {
      res.status(500).json({ error: 'Failed to create ticket' });
      return;
    }
    if ('error' in result) {
      res.status(result.error.includes('already in progress') ? 409 : 400).json({ error: result.error });
      return;
    }
    res.status(201).json(result);
  });

  // PUT /api/tickets/:id
  router.put('/:id', (req: Request, res: Response) => {
    const { title, type, status, body } = req.body;
    const updates: Partial<TicketFrontmatter & { body?: string }> = {};
    if (title !== undefined) updates.title = title;
    if (type !== undefined) updates.type = normalizeTicketType(type as string);
    if (status !== undefined) updates.status = status;
    if (body !== undefined) updates.body = body;

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: 'No fields to update' });
      return;
    }

    const result = updateTicket(config, docRoot, req.params.id as string, updates);
    if (result === null) {
      res.status(500).json({ error: 'Failed to update ticket' });
      return;
    }
    if ('error' in result) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // DELETE /api/tickets/:id
  router.delete('/:id', (req: Request, res: Response) => {
    const deleted = deleteTicket(config, docRoot, req.params.id as string);
    if (!deleted) {
      res.status(404).json({ error: `Ticket "${req.params.id}" not found` });
      return;
    }
    res.json({ success: true, id: req.params.id });
  });

  return router;
}
