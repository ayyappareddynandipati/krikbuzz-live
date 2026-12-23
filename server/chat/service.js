// Fan chat: POST /api/matches/:id/chat {text}, GET /api/matches/:id/chat
// Order: auth -> validate -> rate limit (5 per 10 s per user, 429) -> moderate (422) -> save -> broadcast.
import express from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { config } from '../config.js';
import { parse, httpError } from '../lib/http.js';
import { requireAuth } from '../auth/tokens.js';
import { moderate } from './moderation.js';

/** Sliding-window limiter: at most `limit` attempts per `windowMs` per key. */
export class SlidingWindowLimiter {
  constructor(limit = 5, windowMs = 10000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  /** Returns { ok, retryAfterMs }. Counts the attempt when ok. */
  take(key, now = Date.now()) {
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return { ok: false, retryAfterMs: this.windowMs - (now - list[0]) };
    }
    list.push(now);
    this.hits.set(key, list);
    return { ok: true, retryAfterMs: 0 };
  }

  sweep(now = Date.now()) {
    for (const [k, list] of this.hits) if (!list.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

const bodySchema = z.object({
  text: z.string()
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .transform((s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, 'message is empty').max(280, 'max 280 characters')),
});

export function createChat({ registry, hub, provider }) {
  const limiter = new SlidingWindowLimiter(5, 10000);
  const sweeper = setInterval(() => limiter.sweep(), 60000);
  sweeper.unref();

  function router() {
    const r = express.Router();

    r.get('/:id/chat', async (req, res) => {
      const runner = registry.get(req.params.id);
      if (!runner) throw httpError(404, 'match_not_found', `No match ${req.params.id}`);
      const list = await col.chat().find({ matchId: runner.matchId }, { projection: { userId: 0, moderation: 0 } }).sort({ createdAt: -1 }).limit(50).toArray();
      res.json({ messages: list.reverse().map(toPublic) });
    });

    r.post('/:id/chat', requireAuth, async (req, res) => {
      const runner = registry.get(req.params.id);
      if (!runner) throw httpError(404, 'match_not_found', `No match ${req.params.id}`);
      const { text } = parse(bodySchema, req.body);

      const rl = limiter.take(req.user.id);
      if (!rl.ok) {
        res.set('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
        throw httpError(429, 'rate_limited', 'Slow down: max 5 messages per 10 seconds', { retryAfterMs: rl.retryAfterMs });
      }

      const verdict = await moderate(text, provider, config.moderationTimeoutMs, config.aiModelModeration);
      if (!verdict.allowed) {
        throw httpError(422, 'blocked', `Message blocked: ${verdict.reason}`, { reason: verdict.reason, source: verdict.source });
      }

      const doc = {
        matchId: runner.matchId,
        userId: req.user.id,
        name: req.user.name,
        role: req.user.role,
        text, // stored raw; the UI renders it as text (React escapes it), never as HTML
        createdAt: new Date(),
        moderation: { source: verdict.source },
      };
      const { insertedId } = await col.chat().insertOne(doc);
      doc._id = insertedId;
      const message = toPublic(doc);
      hub.broadcast(runner.matchId, { type: 'chat', matchId: runner.matchId, message });
      res.status(201).json({ message, moderation: verdict.source });
    });

    return r;
  }

  return { router, limiter };
}

function toPublic(d) {
  return { id: String(d._id), name: d.name, role: d.role, text: d.text, createdAt: d.createdAt };
}

/** Keep the chat collection small on the free tier. */
export async function pruneChat(keep = 500) {
  const matches = await col.chat().distinct('matchId');
  for (const matchId of matches) {
    const nth = await col.chat().find({ matchId }).sort({ createdAt: -1 }).skip(keep).limit(1).toArray();
    if (nth[0]) await col.chat().deleteMany({ matchId, createdAt: { $lte: nth[0].createdAt } });
  }
}
