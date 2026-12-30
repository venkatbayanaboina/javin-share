import fs from 'node:fs';
import express, { Router } from 'express';
import type { Welcome } from '../protocol.ts';
import { createInvite } from '../session/invite.ts';
import type { Session } from '../session/session.ts';
import { setTokenCookie } from '../session/tokens.ts';
import { getClientIp, isLocalRequest } from '../utils/request.ts';
import { limitBodyTime } from './guards.ts';

const { version } = JSON.parse(
  fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
);

export function createApiRouter(session: Session): Router {
  const router = Router();
  router.use(limitBodyTime);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const json = express.json({ limit: '1kb' });

  router.get('/v1/health', (_req, res) => {
    res.json({ status: 'ok', version });
  });

  router.get('/welcome', (req, res) => {
    const welcome: Welcome = {
      hostComputer: isLocalRequest(req),
      member: session.tokens.read(req.headers.cookie) !== null,
      hostName: session.hostName,
    };
    res.json(welcome);
  });

  /** Makes this browser the host. Requires JSON, which other websites cannot send unasked. */
  router.post('/session', json, (req, res) => {
    if (!isLocalRequest(req) || !req.is('json')) {
      return res.status(403).json({ error: 'Only the host computer can do this.' });
    }
    const access = session.tokens.read(req.headers.cookie);
    setTokenCookie(res, access?.role === 'host' ? access.token : session.tokens.issue('host'));
    return res.json({});
  });

  router.post('/join', json, (req, res) => {
    const address = getClientIp(req);
    const waitMs = session.pinGuard.waitMs(address);
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000);
      const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
      res.set('Retry-After', String(seconds));
      return res.status(429).json({ error: `Too many wrong PINs. Try again in ${wait}.` });
    }
    if (!session.checkPin(req.body?.pin)) {
      session.pinGuard.failed(address);
      return res.status(400).json({
        error: 'That PIN is not right. It changes every few minutes, so check the host computer.',
      });
    }
    session.pinGuard.succeeded(address);
    const access = session.tokens.read(req.headers.cookie);
    setTokenCookie(res, access?.token ?? session.tokens.issue('client'));
    return res.json({});
  });

  router.get('/invite', async (req, res, next) => {
    if (session.tokens.read(req.headers.cookie)?.role !== 'host') {
      return res.status(403).json({ error: 'Only the host can invite devices.' });
    }
    return createInvite(session).then((invite) => res.json(invite), next);
  });

  return router;
}
