// Builds the Express app: /api routes + the React build, all on one origin.
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { errorHandler, httpError } from './lib/http.js';
import { clientKey } from './lib/client-ip.js';
import { userIdOf } from './auth/tokens.js';
import { authRouter } from './auth/routes.js';
import { matchRouter } from './match/routes.js';
import { getDb } from './db.js';

const CLIENT_DIST = path.resolve('client/dist');

export function createApp({ registry, hub, predictions, chat, ask, commentary, extras = [], scale = null, lease = null }) {
  const app = express();
  app.use(compression()); // gzip JSON and the React build (248 KB JS -> ~78 KB); /ws is not affected
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  // Bearer tokens (not cookies), so open CORS on the API is safe and lets judges test from anywhere.
  app.use('/api', cors({ origin: true, allowedHeaders: ['Content-Type', 'Authorization'] }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', async (_req, res) => {
    let db = 'ok';
    try {
      // answer fast even when the database is unreachable (Render's health check must not hang)
      await Promise.race([getDb().command({ ping: 1 }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1000).unref())]);
    } catch {
      db = 'down';
    }
    const demo = registry.get('demo');
    res.json({
      status: 'ok',
      time: Date.now(),
      uptimeSec: Math.round(process.uptime()),
      db,
      demo: demo ? { seq: demo.seq, loop: demo.loop, maxGapMs: demo.stats.maxGapMs, errors: demo.stats.errors } : null,
      ws: hub ? { connections: hub.stats.connections, dropsSlow: hub.stats.dropsSlow } : null,
      // AI providers, models and quota are for the developer, not for visitors
      ...(config.env === 'production' ? {} : { ai: commentary ? commentary.status() : null }),
      instance: config.instanceId,
      scale: scale ? scale.status() : { redis: false, leader: lease ? lease.isLeader() : true },
    });
  });

  // Generous limits: judges may run many tests from one IP. These only stop brute force.
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.authLimitPerWindow,
    keyGenerator: clientKey,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many auth attempts, try again later', code: 'rate_limited' },
  });
  app.use('/api/auth', authLimiter, authRouter());

  const decorateBall = commentary ? commentary.decorateBall : (b) => b;
  const matches = express.Router();
  matches.use(matchRouter({ registry, openOverFor: predictions.openOverFor, decorateBall }));
  matches.use(predictions.router());
  if (chat) matches.use(chat.router());
  if (ask) {
    const askLimiter = rateLimit({
      windowMs: 60 * 1000,
      limit: config.askLimitPerMin,
      keyGenerator: (req) => userIdOf(req) || clientKey(req), // only a valid token counts as a user
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many questions, slow down', code: 'rate_limited' },
    });
    matches.use('/:id/ask', askLimiter);
    matches.use(ask.router());
  }
  if (commentary) matches.use(commentary.router());
  for (const x of extras) x(matches, app);
  app.use('/api/matches', matches);

  app.use('/api', (req) => {
    throw httpError(404, 'not_found', `No route ${req.method} ${req.originalUrl}`);
  });

  // React build (same origin as /api and /ws)
  if (fs.existsSync(CLIENT_DIST)) {
    app.use(express.static(CLIENT_DIST, {
      index: false,
      setHeaders: (res, file) => {
        if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'no-cache');
      },
    }));
    app.get('/{*splat}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(CLIENT_DIST, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => res.type('text').send('Krikbuzz Live API. Build the client with `npm run build`.'));
  }

  app.use(errorHandler);
  return app;
}
