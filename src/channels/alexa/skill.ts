import type { RequestHandler } from 'express';

export const alexaHandler: RequestHandler = (_req, res) => {
  res.status(501).json({ error: 'alexa_not_enabled', message: 'The Alexa skill is planned for Phase 4.' });
};
