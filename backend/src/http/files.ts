import { Router } from 'express';
import type { Session } from '../session/session.ts';

export function createFilesRouter(session: Session): Router {
  const router = Router();
  const { transfers, tokens } = session;

  /** How much of a file has arrived, for a sender that lost its connection. */
  router.get('/files/:id', (req, res) => {
    const token = tokens.read(req.headers.cookie)?.token;
    const found = transfers.findUpload(req.params.id);
    if (!found || !session.owns(token, found.senderId)) {
      return res.status(404).json({ error: 'This transfer is no longer available.' });
    }
    res.set('Cache-Control', 'no-store');
    if (found.complete) return res.json({ complete: true });
    if (!found.relay) return res.status(404).json({ error: 'This transfer has ended.' });
    return res.json(found.relay.uploadStatus);
  });

  router.post('/files/:id', (req, res, next) => {
    const token = tokens.read(req.headers.cookie)?.token;
    const found = transfers.findUpload(req.params.id);
    if (!found || !session.owns(token, found.senderId)) {
      return res.status(404).json({ error: 'This transfer is no longer available.' });
    }
    if (found.complete) return res.json({ complete: true });
    if (!found.relay) return res.status(410).json({ error: 'This transfer has ended.' });
    return found.relay.handleUpload(req, res).catch(next);
  });

  router.get('/files/:id/download', (req, res) => {
    const token = tokens.read(req.headers.cookie)?.token;
    const { device } = req.query;
    if (!session.owns(token, device)) {
      return res.status(403).json({ error: 'This download belongs to another device.' });
    }
    const relay = transfers.findDownload(req.params.id, device);
    if (!relay) return res.status(404).json({ error: 'This file is no longer available.' });
    return relay.handleDownload(req, res, device);
  });

  return router;
}
