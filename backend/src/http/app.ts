import compression from 'compression';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import { config } from '../config.ts';
import { logger } from '../logger.ts';
import type { Session } from '../session/session.ts';
import { createApiRouter } from './api.ts';
import { createFilesRouter } from './files.ts';
import { checkHost, limitRefusedBody, securityHeaders } from './guards.ts';

/** Addresses of earlier versions, which people may have saved. */
const OLD_PAGES =
  /^\/(pin|(index|host|main|session|send|receive|history|join-pin|pin|send-files|receive-files|session-ended|disconnected)\.html)$/;

export function createApp(session: Session): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders, limitRefusedBody, checkHost);

  app.use('/api', createFilesRouter(session), createApiRouter(session));
  app.get(OLD_PAGES, (_req, res) => res.redirect('/'));
  // Only the page itself. Files that people send must reach them byte for byte, at full speed.
  app.use(compression());
  // The names of built files change with their content.
  app.use(
    '/assets',
    express.static(`${config.frontendDir}/assets`, { maxAge: '1y', immutable: true }),
  );
  app.use(express.static(config.frontendDir, { maxAge: 0 }));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status === 500) logger.error('Request failed:', err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong.' : 'Bad request' });
  });
  return app;
}
