// GET /api/matches, GET /api/matches/:id, GET /api/matches/:id/balls?since=<seq>,
// POST /api/matches/:id/simulate (admin only)
import express from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { parse, httpError } from '../lib/http.js';
import { requireAuth, requireRole } from '../auth/tokens.js';
import { DEMO_ID } from './simulator.js';

export async function loadBallsSince(matchId, since, limit = 1000) {
  return col.balls()
    .find({ matchId, seq: { $gt: since } }, { projection: { _id: 0 } })
    .sort({ seq: 1 })
    .limit(limit)
    .toArray();
}

const simulateSchema = z.object({
  balls: z.number().int().min(1).max(300).optional(),
});

export function matchRouter({ registry, openOverFor, decorateBall }) {
  const r = express.Router();

  const runnerOr404 = (id) => {
    const runner = registry.get(id);
    if (!runner) throw httpError(404, 'match_not_found', `No match ${id}`);
    return runner;
  };

  const summary = (runner) => {
    const s = runner.snapshot();
    const inn = s.scorecard.innings[s.scorecard.current - 1];
    return {
      id: s.id, kind: s.kind, title: s.title, status: s.status, loop: s.loop, seq: s.seq,
      teams: s.teams.map((t) => ({ name: t.name, short: t.short })),
      innings: inn.number, battingTeam: inn.battingTeam,
      score: { runs: inn.runs, wickets: inn.wickets, overs: inn.overs, runRate: inn.runRate, target: inn.target },
      openPrediction: openOverFor(runner),
    };
  };

  r.get('/', (_req, res) => {
    const list = registry.list().sort((a, b) => (a.matchId === DEMO_ID ? -1 : b.matchId === DEMO_ID ? 1 : 0));
    res.json({ matches: list.map(summary) });
  });

  r.get('/:id', (req, res) => {
    const runner = runnerOr404(req.params.id);
    const snap = runner.snapshot();
    snap.lastSix = snap.lastSix.map(decorateBall);
    res.json({ match: { ...snap, openPrediction: openOverFor(runner) } });
  });

  r.get('/:id/balls', async (req, res) => {
    const runner = runnerOr404(req.params.id);
    const sinceRaw = req.query.since ?? '0';
    if (!/^\d+$/.test(String(sinceRaw))) throw httpError(400, 'invalid_input', 'since must be a non-negative integer');
    const since = Number(sinceRaw);
    const limitRaw = Number(req.query.limit ?? 1000);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 3000) : 1000;
    const balls = await loadBallsSince(runner.matchId, since, limit);
    const oldestSeq = runner.oldestSeq;
    res.json({
      balls: balls.map(decorateBall),
      latestSeq: runner.seq,
      oldestSeq,
      // true when the caller asked for balls we no longer keep (only recent loops are stored)
      truncated: oldestSeq != null && since < oldestSeq - 1,
      hasMore: balls.length === limit && balls.at(-1)?.seq < runner.seq,
    });
  });

  // Admin only. Sandbox ids: creates the match and bowls N balls instantly.
  // demo: fast-forwards up to 12 balls through the SAME serialized write queue,
  // so seq stays unique and increasing and the 2.3 s timer keeps running.
  r.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
    const body = parse(simulateSchema, req.body);
    const id = req.params.id;
    const runner = id === DEMO_ID ? registry.get(DEMO_ID) : await registry.getOrCreateSandbox(id);
    if (!runner) throw httpError(400, 'invalid_match_id', 'Sandbox ids: 3-32 chars, a-z 0-9 and -');
    const max = runner.auto ? 12 : 300;
    const n = Math.min(body.balls ?? 1, max);
    const balls = await runner.step(n);
    res.json({
      matchId: runner.matchId,
      bowled: balls.length,
      seq: runner.seq,
      loop: runner.loop,
      lastBall: balls.at(-1),
      openPrediction: openOverFor(runner),
      note: runner.auto ? 'demo fast-forward (max 12 per call); the live timer keeps running' : 'sandbox match: moves only when simulated',
    });
  });

  r.delete('/:id', requireAuth, requireRole('admin'), async (req, res) => {
    if (req.params.id === DEMO_ID) throw httpError(400, 'cannot_delete_demo', 'The demo match cannot be deleted');
    runnerOr404(req.params.id);
    await registry.deleteSandbox(req.params.id);
    res.status(204).end();
  });

  return r;
}
