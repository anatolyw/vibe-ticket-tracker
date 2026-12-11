import express, { Request, Response } from 'express';
import cors from 'cors';
import { createMcpExpressApp } from '@modelcontextprotocol/express';
import { resolve, join } from 'node:path';
import { loadConfig } from './storage/config.js';
import type { VibeTrackerConfig } from './storage/ticket.js';
import { createTicketRouter } from './api/tickets.js';
import { createMCPEndpoint } from './mcp/index.js';

export function createApp(config: VibeTrackerConfig, baseDir: string, distDir: string): express.Application {
  const app = createMcpExpressApp({ host: '127.0.0.1' });
  const docRoot = join(baseDir, config.VIBE_TRACKER_DOC_ROOT);

  // Middleware
  app.use(cors({ origin: [/^http:\/\/localhost(?::\d+)?$/, /^http:\/\/127\.0\.0\.1(?::\d+)?$/] }));

  // API routes
  app.use('/api/tickets', createTicketRouter(config, baseDir));

  // MCP endpoint
  app.use('/mcp', createMCPEndpoint(config, baseDir));

  // Serve Angular static files
  const staticPath = resolve(distDir);
  app.use(express.static(staticPath));

  // SPA fallback
  app.get('*', (_req: Request, res: Response) => {
    res.sendFile(resolve(staticPath, 'index.html'));
  });

  return app;
}

export function startServer(app: express.Application, port: number): void {
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`Vibe Ticket Tracker running at http://localhost:${port}`);
  });
  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(`Failed to start Vibe Ticket Tracker on 127.0.0.1:${port}: ${error.message}`);
    process.exitCode = 1;
  });
}

// If run directly with baseDir, distDir, and port args (not when imported)
if (process.argv.length >= 5 && process.argv[1].endsWith('index.js')) {
  const baseDir = process.argv[2];
  const distDir = process.argv[3];
  const port = parseInt(process.argv[4]);
  const config = loadConfig(baseDir);
  const app = createApp(config, baseDir, distDir);
  startServer(app, port);
}
