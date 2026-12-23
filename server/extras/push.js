// Bonus: Web Push notifications for wickets in the demo match.
// GET  /api/matches/:id/push/key        -> { publicKey } (publicKey null when VAPID keys are not configured,
//                                           so the UI just hides the button and the browser logs no error)
// POST /api/matches/:id/push/subscribe  { subscription } -> 201
// POST /api/matches/:id/push/unsubscribe { endpoint }    -> 204
// Sending never touches the live path: it runs after the ball broadcast, fire and forget.
import express from 'express';
import * as webpush from 'web-push';
import { z } from 'zod';
import { col } from '../db.js';
import { config } from '../config.js';
import { parse, httpError } from '../lib/http.js';

const subSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(800).refine((u) => u.startsWith('https://'), 'https endpoint required'),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }).passthrough(),
});
const MAX_SUBS = 1000;

// The network call, in one replaceable place (tests swap it for a recorder).
export const pushTransport = {
  send: (subscription, payload, options) => webpush.sendNotification(subscription, payload, options),
};

export function createPush() {
  const enabled = !!(config.vapidPublicKey && config.vapidPrivateKey);
  if (enabled) webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  const stats = { sent: 0, failed: 0, removed: 0 };

  async function sendWicket(ball) {
    const subs = await col.pushSubs().find({ matchId: ball.matchId }).limit(MAX_SUBS).toArray();
    const payload = JSON.stringify({
      title: `Wicket! ${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets}`,
      body: `${ball.wicket.playerOut} ${ball.wicket.kind}${ball.wicket.creditedTo ? `, ${ball.bowler} strikes` : ''} (${ball.label})`,
      tag: `wicket-${ball.seq}`,
    });
    await Promise.all(subs.map(async (s) => {
      try {
        await pushTransport.send(s.subscription, payload, { TTL: 60, urgency: 'high' });
        stats.sent++;
      } catch (e) {
        stats.failed++;
        if (e.statusCode === 404 || e.statusCode === 410) {
          stats.removed++;
          await col.pushSubs().deleteOne({ _id: s._id });
        }
      }
    }));
  }

  function onBall(ball) {
    if (!enabled || !ball.wicket || ball.matchId !== 'demo') return;
    sendWicket(ball).catch((e) => console.error('[push] failed', e.message));
  }

  function mount(router) {
    const r = express.Router();
    r.get('/:id/push/key', (_req, res) => {
      res.json({ publicKey: enabled ? config.vapidPublicKey : null });
    });
    r.post('/:id/push/subscribe', async (req, res) => {
      if (!enabled) throw httpError(404, 'push_disabled', 'Push notifications are not configured');
      const { subscription } = parse(subSchema, req.body);
      await col.pushSubs().updateOne(
        { endpoint: subscription.endpoint },
        { $set: { endpoint: subscription.endpoint, subscription, matchId: req.params.id, updatedAt: new Date() } },
        { upsert: true },
      );
      res.status(201).json({ subscribed: true });
    });
    r.post('/:id/push/unsubscribe', async (req, res) => {
      const endpoint = String(req.body?.endpoint || '');
      if (endpoint) await col.pushSubs().deleteOne({ endpoint });
      res.status(204).end();
    });
    router.use(r);
  }

  return { onBall, mount, stats, enabled };
}
