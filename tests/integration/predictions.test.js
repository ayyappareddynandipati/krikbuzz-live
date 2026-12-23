import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, ADMIN, FAN, wsClient } from '../helpers.js';

let t;
let admin;
let col; // imported after setup() so config sees the test env
before(async () => {
  t = await setup();
  ({ col } = await import('../../server/db.js'));
  admin = await t.api.login(ADMIN);
});
after(async () => t.stop());

const sim = (id, balls) => t.api.post(`/api/matches/${id}/simulate`, { balls }, admin);

test('predict the next over only; duplicates and locked overs get 409', async () => {
  const id = 'pr-basic';
  let r = await sim(id, 3); // over 1 in progress
  assert.deepEqual([r.body.openPrediction.innings, r.body.openPrediction.over], [1, 2]);
  const fan = await t.api.login(FAN);
  const ok = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: '6-10' }, fan);
  assert.equal(ok.status, 201);
  const dup = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: '0-5' }, fan);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'duplicate_prediction');
  const past = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 1, bucket: '0-5' }, fan);
  assert.equal(past.status, 409);
  assert.equal(past.body.code, 'prediction_locked');
  const future = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 5, bucket: '0-5' }, fan);
  assert.equal(future.status, 409);
  assert.equal(future.body.code, 'not_open_yet');
  const bad = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: '7-9' }, fan);
  assert.equal(bad.status, 400);
  const anon = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: '0-5' });
  assert.equal(anon.status, 401);
});

test('scoring after the over: 10 exact, 3 adjacent, 0 otherwise; leaderboard broadcast live', async () => {
  const id = 'pr-score';
  await sim(id, 1);
  const runner = t.registry.get(id);
  const script = runner.script;
  const over2Runs = script.balls.filter((b) => b.innings === 1 && b.over === 2).reduce((s, b) => s + b.runs, 0);
  const exact = over2Runs <= 5 ? '0-5' : over2Runs <= 10 ? '6-10' : '11+';
  const others = ['0-5', '6-10', '11+'].filter((b) => b !== exact);
  const users = await Promise.all([t.api.signup('Exact'), t.api.signup('Other1'), t.api.signup('Other2')]);
  const buckets = [exact, ...others];
  for (let i = 0; i < 3; i++) {
    const r = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: buckets[i] }, users[i].token);
    assert.equal(r.status, 201);
  }
  const ws = wsClient(t.url, { matchId: id });
  await ws.waitFor((m) => m.type === 'live');
  // finish over 2
  const lastOfOver2 = script.balls.findIndex((b) => b.innings === 1 && b.over === 2 && b.overComplete);
  await sim(id, lastOfOver2 + 1 - runner.idx);
  const lb = await ws.waitFor((m) => m.type === 'leaderboard');
  const pts = Object.fromEntries(lb.leaderboard.map((e) => [e.name, e.points]));
  const expectFor = (b) => (b === exact ? 10 : Math.abs(['0-5', '6-10', '11+'].indexOf(b) - ['0-5', '6-10', '11+'].indexOf(exact)) === 1 ? 3 : 0);
  assert.equal(pts.Exact, 10);
  assert.equal(pts.Other1, expectFor(buckets[1]));
  assert.equal(pts.Other2, expectFor(buckets[2]));
  const rest = await t.api.get(`/api/matches/${id}/leaderboard`);
  assert.equal(rest.status, 200);
  assert.equal(rest.body.leaderboard[0].name, 'Exact');
  await ws.close();

  // scoring is idempotent: running it again changes nothing
  const again = await t.predictions.scoreOver(id, runner.loop, 1, 2);
  assert.equal(again.scored, 0);
  const rest2 = await t.api.get(`/api/matches/${id}/leaderboard`);
  assert.deepEqual(rest2.body.leaderboard, rest.body.leaderboard);
});

test('lock race: predictions racing the first ball of the over are either accepted before it or rejected', async () => {
  const id = 'pr-race';
  await sim(id, 1);
  const runner = t.registry.get(id);
  const users = await Promise.all(Array.from({ length: 40 }, (_, i) => t.api.signup(`Racer${i}`)));
  // bowl up to the last ball of over 1, so the next ball is over 2's first ball
  const lastOfOver1 = runner.script.balls.findIndex((b) => b.innings === 1 && b.over === 1 && b.overComplete);
  await sim(id, lastOfOver1 + 1 - runner.idx);
  // fire 40 predictions for over 2 while the first ball of over 2 is bowled
  const reqs = users.map((u, i) =>
    new Promise((r) => setTimeout(r, i * 2)).then(() => t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 2, bucket: '0-5' }, u.token)),
  );
  await new Promise((r) => setTimeout(r, 70));
  const [firstBall] = await runner.step(1);
  assert.equal(firstBall.over, 2);
  const results = await Promise.all(reqs);
  const accepted = results.filter((r) => r.status === 201);
  const locked = results.filter((r) => r.status === 409);
  assert.equal(accepted.length + locked.length, 40, `unexpected statuses ${results.map((r) => r.status)}`);
  for (const r of accepted) assert.ok(new Date(r.body.prediction.createdAt).getTime() <= firstBall.ts, 'accepted before the lock');
  // anything stored for over 2 was created before its first ball
  const stored = await col.predictions().find({ matchId: id, innings: 1, over: 2 }).toArray();
  assert.equal(stored.length, accepted.length);
  for (const p of stored) assert.ok(p.createdAt.getTime() <= firstBall.ts);
  console.log(`# lock race: ${accepted.length} accepted, ${locked.length} locked`);
});

test('concurrent duplicate predictions: exactly one wins (unique index)', async () => {
  const id = 'pr-dup';
  const r = await sim(id, 2);
  const { innings, over } = r.body.openPrediction;
  const u = await t.api.signup('Doubler');
  const results = await Promise.all(Array.from({ length: 10 }, () => t.api.post(`/api/matches/${id}/predictions`, { innings, over, bucket: '11+' }, u.token)));
  assert.equal(results.filter((x) => x.status === 201).length, 1);
  assert.equal(results.filter((x) => x.status === 409).length, 9);
});

test('innings 2 over 1 is open during the last over of innings 1, and unplayed overs are voided', async () => {
  const id = 'pr-innings';
  await sim(id, 1);
  const runner = t.registry.get(id);
  const balls = runner.script.balls;
  const endInn1 = balls.findIndex((b) => b.innings === 1 && b.inningsComplete);
  const lastOver = balls[endInn1].over;
  // go to the first ball of innings 1's last over
  const firstOfLast = balls.findIndex((b) => b.innings === 1 && b.over === lastOver);
  await sim(id, firstOfLast + 1 - runner.idx);
  const m = await t.api.get(`/api/matches/${id}`);
  const open = m.body.match.openPrediction;
  if (lastOver === 20) assert.deepEqual([open.innings, open.over], [2, 1]);
  else assert.deepEqual([open.innings, open.over], [1, lastOver + 1]); // all out early: over lastOver+1 never happens
  const u = await t.api.signup('Inn');
  const p = await t.api.post(`/api/matches/${id}/predictions`, { innings: open.innings, over: open.over, bucket: '6-10' }, u.token);
  assert.equal(p.status, 201);
  await sim(id, endInn1 + 1 - runner.idx);
  const after = await t.api.get(`/api/matches/${id}`);
  assert.deepEqual([after.body.match.openPrediction.innings, after.body.match.openPrediction.over], [2, 1]);
  if (lastOver !== 20) {
    await new Promise((r) => setTimeout(r, 200));
    const doc = await col.predictions().findOne({ matchId: id, innings: 1, over: lastOver + 1 });
    assert.equal(doc.status, 'void');
  }
});

test('end of match opens over 1 of the next loop', async () => {
  const id = 'pr-loop';
  await sim(id, 1);
  const runner = t.registry.get(id);
  const n = runner.script.balls.length;
  await sim(id, n - runner.idx); // last ball of the match
  const m = await t.api.get(`/api/matches/${id}`);
  const open = m.body.match.openPrediction;
  assert.deepEqual([open.loop, open.innings, open.over], [runner.loop + 1, 1, 1]);
  const u = await t.api.signup('Looper');
  const p = await t.api.post(`/api/matches/${id}/predictions`, { innings: 1, over: 1, bucket: '0-5' }, u.token);
  assert.equal(p.status, 201);
  assert.equal(p.body.prediction.loop, runner.loop + 1);
  const next = await sim(id, 1);
  assert.equal(next.body.lastBall.loop, runner.loop);
  assert.equal(next.body.lastBall.seq, n + 1, 'seq keeps increasing across loops');
  assert.equal(next.body.lastBall.score.runs, next.body.lastBall.runs, 'score reset');
});
