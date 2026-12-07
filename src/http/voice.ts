import express, { Router } from 'express';
import type { CallService } from '../modules/calls/service.js';
import type { Logger } from '../utils/logger.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

/**
 * Public routes the calling provider (Vobiz or Plivo) uses during a call. No dashboard login here:
 * each call has its own unguessable token, and the clips are the office's generic greeting.
 */
export function createVoiceRouter(calls: CallService, logger: Logger): Router {
  const router = Router();
  router.use(express.urlencoded({ extended: false, limit: '64kb' }), express.json({ limit: '64kb' }));

  const answer: express.RequestHandler = async (req, res) => {
    const token = String(req.params.token);
    res.type('application/xml');
    if (!TOKEN_RE.test(token)) {
      res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      return;
    }
    try {
      res.send(await calls.answerXml(token));
    } catch (err) {
      logger.error({ err }, 'voice answer failed');
      res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    }
  };
  router.post('/answer/:token', answer);
  router.get('/answer/:token', answer);

  router.post('/hangup/:token', async (req, res) => {
    const token = String(req.params.token);
    if (TOKEN_RE.test(token)) {
      await calls.hangup(token, (req.body ?? {}) as Record<string, unknown>).catch((err: unknown) => logger.error({ err }, 'voice hangup failed'));
    }
    res.status(200).send('ok');
  });

  router.get('/clips/:file', async (req, res) => {
    const m = /^(message)\.(mp3|wav)$/.exec(String(req.params.file));
    const clip = m ? await calls.readClip(m[1]!).catch(() => null) : null;
    if (!clip) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', clip.mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(clip.data);
  });

  return router;
}
