import { readFileSync, writeFileSync, unlinkSync, existsSync, readdirSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { marked } from 'marked';
import { VibeTrackerConfig, normalizeTicketType } from './config.js';
export type { VibeTrackerConfig };
import TicketSchema from './ticket-schema.json' with { type: 'json' };
import { Validator } from 'jsonschema';

export interface TicketFrontmatter {
  id: string;
  title: string;
  type: string;
  status: 'open' | 'closed';
  created: string;
  updated: string;
  idempotency_hash?: string;
  request_hash?: string;
}

export interface TicketBody {
  raw: string;
  html: string;
}

export interface Ticket extends TicketFrontmatter {
  body: TicketBody;
}

export interface TicketSummary {
  id: string;
  title: string;
  type: string;
  status: 'open' | 'closed';
  created: string;
  updated: string;
}

function validateFrontmatter(frontmatter: Record<string, unknown>, typeOptions: string[]): string | null {
  const schema = { ...TicketSchema } as Record<string, unknown>;
  const typeProp = (schema as any).properties?.type;
  if (typeProp && Array.isArray(typeOptions)) {
    typeProp.enum = typeOptions;
  }
  const validator = new Validator();
  const result = validator.validate(frontmatter, schema as any);
  if (!result.valid) {
    return result.errors.map((e) => {
      const path = e.path.join('.');
      return `${path || '/'}: ${e.message}`;
    }).join('; ');
  }
  return null;
}

function sanitizeTitleForFilename(title: string, maxLength: number): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxLength);
}

export function generateFilename(prefix: string, num: number, title: string, suffixLength: number): string {
  const numStr = String(num).padStart(5, '0');
  const suffix = sanitizeTitleForFilename(title, suffixLength);
  return `${prefix}-${numStr}-${suffix}.md`;
}

function generateTicketId(prefix: string, num: number): string {
  const numStr = String(num).padStart(5, '0');
  return `${prefix}-${numStr}`;
}

function parseTicketFile(filePath: string, config: VibeTrackerConfig): [Ticket, string] | null {
  if (!existsSync(filePath)) return null;
  const content = readFileSync(filePath, 'utf-8');
  const parts = content.split(/^---\s*$/m);
  if (parts.length < 2) {
    // Try without frontmatter
    return [
      {
        id: generateTicketId(config.VIBE_TRACKER_TICKET_PREFIX, 0),
        title: basename(filePath, '.md'),
        type: config.VIBE_TRACKER_TICKET_TYPE_OPTIONS[0],
        status: 'open',
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
        body: { raw: content, html: marked.parse(content) as string },
      },
      filePath,
    ];
  }

  try {
    const frontmatter = parse(parts[1]) as TicketFrontmatter;
    const bodyRaw = parts.slice(2).join('---\n---').trim();
    const html = marked.parse(bodyRaw) as string;

    const parsedNum = (() => {
      const trimmed = parts[0].trim();
      const match = trimmed.match(/\d+$/);
      return match ? parseInt(match[0]) : 0;
    })();
    const autoId = `${config.VIBE_TRACKER_TICKET_PREFIX}-${String(parsedNum).padStart(5, '0')}`;

    return [
      {
        id: frontmatter.id || autoId,
        title: frontmatter.title || basename(filePath, '.md'),
        type: frontmatter.type || config.VIBE_TRACKER_TICKET_TYPE_OPTIONS[0],
        status: frontmatter.status || 'open',
        created: frontmatter.created || new Date().toISOString(),
        updated: frontmatter.updated || new Date().toISOString(),
        ...(typeof frontmatter.idempotency_hash === 'string' ? { idempotency_hash: frontmatter.idempotency_hash } : {}),
        ...(typeof frontmatter.request_hash === 'string' ? { request_hash: frontmatter.request_hash } : {}),
        body: { raw: bodyRaw, html },
      },
      filePath,
    ];
  } catch {
    return null;
  }
}

function buildContent(frontmatter: Partial<TicketFrontmatter>, body: string, config?: VibeTrackerConfig): string {
  const fm: TicketFrontmatter = {
    id: frontmatter.id || '',
    title: frontmatter.title || '',
    type: frontmatter.type || (config ? config.VIBE_TRACKER_TICKET_TYPE_OPTIONS[0] : 'issue'),
    status: frontmatter.status || 'open',
    created: frontmatter.created || new Date().toISOString(),
    updated: frontmatter.updated || new Date().toISOString(),
    ...(frontmatter.idempotency_hash ? { idempotency_hash: frontmatter.idempotency_hash } : {}),
    ...(frontmatter.request_hash ? { request_hash: frontmatter.request_hash } : {}),
  };
  return `---\n${stringify(fm)}---\n${body}`;
}

export function getDocRoot(config: VibeTrackerConfig, baseDir: string): string {
  const root = resolve(baseDir, config.VIBE_TRACKER_DOC_ROOT);
  if (!existsSync(root)) {
    mkdirSync(root, { recursive: true });
  }
  return root;
}

export function getNextNumber(docRoot: string, config: VibeTrackerConfig): number {
  const files = readdirSync(docRoot);
  const pattern = new RegExp(`^${config.VIBE_TRACKER_TICKET_PREFIX}-\\d{5}-`);
  let maxNum = 0;
  for (const file of files) {
    if (pattern.test(file)) {
      const match = file.match(/-(\d{5})-/);
      if (match) {
        const num = parseInt(match[1]);
        if (num > maxNum) maxNum = num;
      }
    }
  }
  const sequencePath = resolve(docRoot, '.ticket-sequence');
  if (existsSync(sequencePath)) {
    const savedNumber = Number(readFileSync(sequencePath, 'utf-8').trim());
    if (Number.isSafeInteger(savedNumber) && savedNumber > maxNum) maxNum = savedNumber;
  }
  return maxNum + 1;
}

export function getTicket(config: VibeTrackerConfig, docRoot: string, ticketId: string): Ticket | null {
  const files = readdirSync(docRoot);
  for (const file of files) {
    if (file.startsWith(`${ticketId}-`)) {
      const result = parseTicketFile(resolve(docRoot, file), config);
      return result ? result[0] : null;
    }
  }
  return null;
}

export function getAllTickets(config: VibeTrackerConfig, docRoot: string): Ticket[] {
  if (!existsSync(docRoot)) return [];
  const files = readdirSync(docRoot);
  const tickets: Ticket[] = [];
  for (const file of files) {
    if (file.endsWith('.md') && file.startsWith(`${config.VIBE_TRACKER_TICKET_PREFIX}-`)) {
      const result = parseTicketFile(resolve(docRoot, file), config);
      if (result) tickets.push(result[0]);
    }
  }
  return tickets.sort((a, b) => new Date(b.updated).getTime() - new Date(a.updated).getTime());
}

export function getTicketSummaries(config: VibeTrackerConfig, docRoot: string): TicketSummary[] {
  const tickets = getAllTickets(config, docRoot);
  return tickets.map(t => ({
    id: t.id,
    title: t.title,
    type: t.type,
    status: t.status,
    created: t.created,
    updated: t.updated,
  }));
}

export function createTicket(config: VibeTrackerConfig, docRoot: string, title: string, type: string, description: string, idempotencyKey?: string): Ticket | null | { error: string } {
  const normalizedType = normalizeTicketType(type);
  if (!config.VIBE_TRACKER_TICKET_TYPE_OPTIONS.includes(normalizedType)) {
    return { error: `Invalid type "${type}". Allowed: ${config.VIBE_TRACKER_TICKET_TYPE_OPTIONS.join(', ')}` };
  }

  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const idempotencyHash = idempotencyKey?.trim() ? hash(idempotencyKey.trim()) : undefined;
  const requestHash = hash(JSON.stringify({ title: title.trim(), type: normalizedType, description }));
  const findPrior = () => idempotencyHash
    ? getAllTickets(config, docRoot).find(ticket => ticket.idempotency_hash === idempotencyHash)
    : undefined;
  const checkPrior = (): Ticket | undefined | { error: string } => {
    const prior = findPrior();
    if (!prior) return undefined;
    if (prior.request_hash !== requestHash) return { error: 'Idempotency key was already used with a different ticket payload' };
    return prior;
  };
  const prior = checkPrior();
  if (prior) return prior;

  // Protect numbering and idempotency when multiple server processes share docRoot.
  const lockPath = resolve(docRoot, '.ticket-create.lock');
  let lockFd: number;
  const lockDeadline = Date.now() + 5_000;
  for (;;) {
    try {
      lockFd = openSync(lockPath, 'wx');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        return { error: 'Unable to acquire the ticket creation lock' };
      }
      const priorWhileWaiting = checkPrior();
      if (priorWhileWaiting) return priorWhileWaiting;
      if (Date.now() >= lockDeadline) {
        return { error: 'Ticket creation is already in progress; retry with the same idempotency key' };
      }
      // The operation is synchronous and short; yield briefly so a different
      // server process holding the filesystem lock can finish.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const lockedPrior = checkPrior();
    if (lockedPrior) return lockedPrior;
    const num = getNextNumber(docRoot, config);
    // Keep numbering monotonic even if the latest ticket is later deleted.
    writeFileSync(resolve(docRoot, '.ticket-sequence'), String(num), { encoding: 'utf-8' });
    const id = generateTicketId(config.VIBE_TRACKER_TICKET_PREFIX, num);
    const filename = generateFilename(config.VIBE_TRACKER_TICKET_PREFIX, num, title, config.VIBE_TRACKER_TICKET_SUFFIX_LENGTH);

    // Handle name collision
    let finalFilename = filename;
    let counter = 1;
    while (existsSync(resolve(docRoot, finalFilename))) {
      finalFilename = `${config.VIBE_TRACKER_TICKET_PREFIX}-${String(num).padStart(5, '0')}-${sanitizeTitleForFilename(title, config.VIBE_TRACKER_TICKET_SUFFIX_LENGTH).slice(0, config.VIBE_TRACKER_TICKET_SUFFIX_LENGTH - String(counter).length)}-${counter}.md`;
      counter++;
    }

    const now = new Date().toISOString();
    const frontmatter: Partial<TicketFrontmatter> = {
      id,
      title,
      type: normalizedType,
      status: 'open',
      created: now,
      updated: now,
      ...(idempotencyHash ? { idempotency_hash: idempotencyHash, request_hash: requestHash } : {}),
    };

    const body = description
      ? `## Description\n${description}\n\n## Tasks\n- [ ] Plan implementation\n\n## Notes\n- None yet.\n\n## Changes\n### Files modified\n- (pending)\n\n### Code changes summary\n- (pending)\n\n<!-- Generated with vibe-ticket-tracker · https://github.com/anatolyw/vibe-ticket-tracker -->\n`
      : `## Description\n\n## Tasks\n- [ ] Plan implementation\n\n## Notes\n- None yet.\n\n## Changes\n### Files modified\n- (pending)\n\n### Code changes summary\n- (pending)\n\n<!-- Generated with vibe-ticket-tracker · https://github.com/anatolyw/vibe-ticket-tracker -->\n`;

    const content = buildContent(frontmatter, body, config);
    const filePath = resolve(docRoot, finalFilename);
    writeFileSync(filePath, content, { encoding: 'utf-8', flag: 'wx' });

    const result = parseTicketFile(filePath, config);
    return result ? result[0] : null;
  } finally {
    closeSync(lockFd);
    try { unlinkSync(lockPath); } catch { /* lock was already removed */ }
  }
}

export function updateTicket(config: VibeTrackerConfig, docRoot: string, ticketId: string, updates: Partial<TicketFrontmatter & { body?: string }>): Ticket | null | { error: string } {
  // Find the ticket file and path
  const files = readdirSync(docRoot);
  let filePath: string | null = null;
  let existing: Ticket | null = null;
  for (const file of files) {
    if (file.startsWith(`${ticketId}-`)) {
      const resolvedPath = resolve(docRoot, file);
      const result = parseTicketFile(resolvedPath, config);
      if (result) {
        existing = result[0];
        filePath = result[1];
        break;
      }
    }
  }
  if (!existing) return { error: `Ticket "${ticketId}" not found` };
  if (!filePath) return null;

  const updatedFm: Partial<TicketFrontmatter> = {
    id: existing.id,
    title: updates.title ?? existing.title,
    type: updates.type !== undefined ? normalizeTicketType(updates.type) : existing.type,
    status: updates.status ?? existing.status,
    created: existing.created,
    updated: updates.updated ?? new Date().toISOString(),
    ...(existing.idempotency_hash ? { idempotency_hash: existing.idempotency_hash } : {}),
    ...(existing.request_hash ? { request_hash: existing.request_hash } : {}),
  };

  // Validate against schema (dynamic type enum)
  const validationError = validateFrontmatter(updatedFm, config.VIBE_TRACKER_TICKET_TYPE_OPTIONS);
  if (validationError) return { error: validationError };

  const body = updates.body ?? existing.body.raw;
  const content = buildContent(updatedFm, body);
  writeFileSync(filePath, content, 'utf-8');

  const result = parseTicketFile(filePath, config);
  return result ? result[0] : null;
}

export function deleteTicket(config: VibeTrackerConfig, docRoot: string, ticketId: string): boolean {
  // Find the ticket file
  const files = readdirSync(docRoot);
  for (const file of files) {
    if (file.startsWith(`${ticketId}-`)) {
      try {
        unlinkSync(resolve(docRoot, file));
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

export function findTicketFile(config: VibeTrackerConfig, docRoot: string, ticketId: string): string | null {
  const files = readdirSync(docRoot);
  for (const file of files) {
    if (file.startsWith(`${ticketId}-`)) {
      return resolve(docRoot, file);
    }
  }
  return null;
}
