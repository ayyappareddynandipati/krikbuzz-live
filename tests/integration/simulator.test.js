// Demo simulator: timing, loops, pruning and restart continuity.
// Uses 1-over innings and a fast interval so loops finish in a few seconds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { testEnv, startMongo, startApp, api, sleep, seqProblems, wsClient } from '../helpers.js';

let mongod;
before(async () => {
  testEnv({ SIMULATOR_ENABLED: 'true', BALL_INTERVAL_MS: '40', OVERS_PER_INNINGS: '1', KEEP_LOOPS: '2' });
  mongod = await startMongo();
});
after(async () => mongod.stop());

test('demo runs by itself, loops, resets score not seq, prunes old loops, and survives a restart', async () => {
  let app = await startApp(mongod);
  const c = wsClient(app.url, { matchId: 'demo' });
  await sleep(2500);
  const first = app.registry.get('demo');
  assert.ok(first.seq > 30, `seq ${first.seq}`);
  assert.ok(first.loop >= 3, `loop ${first.loop}`);
  assert.ok(first.stats.maxGapMs < 1000, `max gap ${first.stats.maxGapMs}`);

  // live clients saw consecutive seqs across loop boundaries
  const live = c.balls();
  assert.deepEqual(seqProblems(live), []);
  const loopStarts = live.filter((b, i) => i > 0 && b.loop !== live[i - 1].loop);
  assert.ok(loopStarts.length >= 1);
  for (const b of loopStarts) {
    assert.equal(b.idx, 0);
    assert.equal(b.score.runs, b.runs, 'score resets on a new loop');
  }
  await c.close();

  // pruning: only KEEP_LOOPS recent loops are kept, and the API says so
  await sleep(300);
  const all = await api(app.url).get('/api/matches/demo/balls?since=0');
  const loops = new Set(all.body.balls.map((b) => b.loop));
  assert.ok(loops.size <= 3, `loops kept: ${[...loops]}`);
  assert.equal(all.body.truncated, true);
  assert.ok(all.body.oldestSeq > 1);

  // restart
  await app.close();
  const before = { seq: first.seq, loop: first.loop, idx: first.idx, last: first.lastBall };
  app = await startApp(mongod);
  const second = app.registry.get('demo');
  assert.equal(second.seq, before.seq, 'seq restored');
  assert.equal(second.loop, before.loop, 'loop restored');
  assert.equal(second.idx, before.idx, 'position restored');
  const c2 = wsClient(app.url, { matchId: 'demo', since: before.seq });
  await c2.waitFor((m) => m.type === 'ball' && m.seq === before.seq + 3, 3000);
  const after = c2.balls();
  assert.equal(after[0].seq, before.seq + 1, 'continues at seq+1');
  assert.deepEqual(seqProblems(after), []);
  const next = after[0];
  if (next.loop === before.loop) {
    assert.equal(next.idx, before.last.idx + 1, 'next scripted ball');
    if (next.innings === before.last.innings) assert.equal(next.score.runs, before.last.score.runs + next.runs, 'score continues');
  } else {
    assert.equal(next.score.runs, next.runs, 'new loop starts from zero');
  }
  await c2.close();
  await app.close();
});
