// Predictions: POST /api/matches/:id/predictions, GET /api/matches/:id/leaderboard,
// GET /api/matches/:id/predictions/me. Scoring runs after each over, off the hot path.
import express from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { parse, httpError } from '../lib/http.js';
import { requireAuth } from '../auth/tokens.js';
import { BUCKETS, nextOpenOver, pointsFor, bucketOf } from './logic.js';

const bodySchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(BUCKETS),
});

export function createPredictions({ registry, hub }) {
  const leaderboards = new Map(); // matchId -> cached top list

  function openOverFor(runner) {
    const open = nextOpenOver(runner.lockPosition, runner.overs);
    return { ...open, buckets: BUCKETS, locksAt: 'first ball of that over (server time)' };
  }

  async function computeLeaderboard(matchId, limit = 20) {
    const rows = await col.predictions().aggregate([
      { $match: { matchId, status: 'scored' } },
      { $group: { _id: '$userId', name: { $last: '$userName' }, points: { $sum: '$points' }, predictions: { $sum: 1 }, exact: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } } } },
      { $sort: { points: -1, exact: -1, predictions: 1, _id: 1 } },
      { $limit: limit },
    ]).toArray();
    const list = rows.map((r, i) => ({ rank: i + 1, userId: String(r._id), name: r.name, points: r.points, predictions: r.predictions, exact: r.exact }));
    leaderboards.set(matchId, list);
    return list;
  }

  /**
   * Score one finished over. Safe to run any number of times: it only touches
   * predictions still 'pending', and each update is a single atomic updateMany.
   */
  async function scoreOver(matchId, loop, innings, over) {
    const balls = await col.balls().find({ matchId, loop, innings, over }, { projection: { runs: 1, ts: 1 } }).toArray();
    if (!balls.length) return { scored: 0 };
    const runs = balls.reduce((s, b) => s + b.runs, 0); // extras count
    const firstBallTs = Math.min(...balls.map((b) => b.ts));
    const base = { matchId, loop, innings, over, status: 'pending' };
    let scored = 0;
    // Anything created at/after the over's first ball is late (defence in depth on top of the live lock check).
    const late = await col.predictions().updateMany(
      { ...base, createdAt: { $gte: new Date(firstBallTs) } },
      { $set: { status: 'void', reason: 'late', actualRuns: runs, points: 0, scoredAt: new Date() } },
    );
    for (const bucket of BUCKETS) {
      const r = await col.predictions().updateMany(
        { ...base, bucket },
        { $set: { status: 'scored', points: pointsFor(bucket, runs), actualRuns: runs, actualBucket: bucketOf(runs), scoredAt: new Date() } },
      );
      scored += r.modifiedCount;
    }
    if (scored || late.modifiedCount) {
      const top = await computeLeaderboard(matchId);
      hub?.broadcast(matchId, { type: 'leaderboard', matchId, leaderboard: top });
      hub?.broadcast(matchId, { type: 'over_scored', matchId, loop, innings, over, runs, bucket: bucketOf(runs) });
    }
    return { scored, runs, voided: late.modifiedCount };
  }

  /** Overs that will never be bowled (innings ended early) are voided. */
  async function voidUnplayed(matchId, loop, innings, lastOver) {
    await col.predictions().updateMany(
      { matchId, loop, innings, over: { $gt: lastOver }, status: 'pending' },
      { $set: { status: 'void', reason: 'over not bowled', points: 0, scoredAt: new Date() } },
    );
  }

  function onBall(ball) {
    if (!ball.overComplete) return;
    (async () => {
      await scoreOver(ball.matchId, ball.loop, ball.innings, ball.over);
      if (ball.inningsComplete) await voidUnplayed(ball.matchId, ball.loop, ball.innings, ball.over);
    })().catch((e) => console.error('[predictions] scoring failed', e.message));
  }

  /** After a restart, score anything we missed while down. */
  async function catchUp() {
    const pending = await col.predictions().aggregate([
      { $match: { status: 'pending' } },
      { $group: { _id: { matchId: '$matchId', loop: '$loop', innings: '$innings', over: '$over' } } },
    ]).toArray();
    for (const { _id: k } of pending) {
      const runner = registry.get(k.matchId);
      if (!runner) continue;
      const done = await col.balls().findOne({ matchId: k.matchId, loop: k.loop, innings: k.innings, over: k.over, overComplete: true });
      if (done) await scoreOver(k.matchId, k.loop, k.innings, k.over);
      const ended = await col.balls().findOne({ matchId: k.matchId, loop: k.loop, innings: k.innings, inningsComplete: true });
      if (ended && ended.over < k.over) await voidUnplayed(k.matchId, k.loop, k.innings, ended.over);
      if (k.loop < runner.loop - 1) await voidUnplayed(k.matchId, k.loop, k.innings, 0); // very old: never scoreable
    }
  }

  function router() {
    const r = express.Router();

    r.post('/:id/predictions', requireAuth, async (req, res) => {
      const runner = registry.get(req.params.id);
      if (!runner) throw httpError(404, 'match_not_found', `No match ${req.params.id}`);
      const body = parse(bodySchema, req.body);
      // Synchronous check + timestamp: nothing can run between them (single thread),
      // and the simulator moves lockPosition before it saves the first ball of an over.
      const open = nextOpenOver(runner.lockPosition, runner.overs);
      const createdAt = new Date();
      if (body.innings !== open.innings || body.over !== open.over) {
        const past = body.innings < open.innings || (body.innings === open.innings && body.over < open.over);
        throw httpError(409, past ? 'prediction_locked' : 'not_open_yet',
          past ? 'That over has started or finished: predictions are locked' : 'Only the next over is open for predictions',
          { open: { innings: open.innings, over: open.over } });
      }
      const doc = {
        userId: req.user.id, userName: req.user.name, matchId: runner.matchId,
        loop: open.loop, innings: body.innings, over: body.over, bucket: body.bucket,
        status: 'pending', points: null, createdAt,
      };
      try {
        const { insertedId } = await col.predictions().insertOne(doc);
        doc._id = insertedId;
      } catch (e) {
        if (e?.code === 11000) throw httpError(409, 'duplicate_prediction', 'You already predicted this over');
        throw e;
      }
      res.status(201).json({ prediction: { id: String(doc._id), matchId: doc.matchId, loop: doc.loop, innings: doc.innings, over: doc.over, bucket: doc.bucket, status: doc.status, createdAt } });
    });

    r.get('/:id/predictions/me', requireAuth, async (req, res) => {
      const runner = registry.get(req.params.id);
      if (!runner) throw httpError(404, 'match_not_found', `No match ${req.params.id}`);
      const list = await col.predictions().find({ matchId: runner.matchId, userId: req.user.id }, { projection: { userId: 0 } }).sort({ createdAt: -1 }).limit(30).toArray();
      const total = await col.predictions().aggregate([{ $match: { matchId: runner.matchId, userId: req.user.id, status: 'scored' } }, { $group: { _id: null, points: { $sum: '$points' } } }]).toArray();
      res.json({ predictions: list.map(({ _id, ...p }) => ({ id: String(_id), ...p })), points: total[0]?.points || 0, open: openOverFor(runner) });
    });

    r.get('/:id/leaderboard', async (req, res) => {
      const runner = registry.get(req.params.id);
      if (!runner) throw httpError(404, 'match_not_found', `No match ${req.params.id}`);
      const list = leaderboards.get(runner.matchId) || (await computeLeaderboard(runner.matchId));
      res.json({ matchId: runner.matchId, leaderboard: list });
    });

    return r;
  }

  return { router, onBall, openOverFor, scoreOver, catchUp, computeLeaderboard };
}
