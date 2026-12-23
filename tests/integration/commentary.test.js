import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, ADMIN, wsClient } from '../helpers.js';

let t;
let createCommentary;
let col;
before(async () => {
  t = await setup();
  ({ createCommentary } = await import('../../server/ai/commentary.js'));
  ({ col } = await import('../../server/db.js'));
});
after(async () => t.stop());

test('with AI off, each ball is followed by a template commentary message linked by seq', async () => {
  const admin = await t.api.login(ADMIN);
  await t.api.post('/api/matches/com-live/simulate', { balls: 1 }, admin);
  const c = wsClient(t.url, { matchId: 'com-live' });
  await c.waitFor((m) => m.type === 'live');
  await t.api.post('/api/matches/com-live/simulate', { balls: 3 }, admin);
  const last = await c.waitFor((m) => m.type === 'commentary' && m.seq === 4);
  assert.equal(last.source, 'template');
  const order = c.messages.filter((m) => m.type === 'ball' || m.type === 'commentary').map((m) => `${m.type[0]}${m.seq}`);
  assert.deepEqual(order, ['b2', 'c2', 'b3', 'c3', 'b4', 'c4'], 'ball first, then its commentary');
  const rest = await t.api.get('/api/matches/com-live/balls?since=0');
  assert.ok(rest.body.balls.every((b) => typeof b.commentary === 'string' && b.commentary.length > 5));
  await c.close();
});

test('background generation: one request per over, valid AI lines stored, bad lines retried then templated', async () => {
  const calls = [];
  const fake = {
    status: () => ({}),
    async json({ user }) {
      const { deliveries } = JSON.parse(user);
      calls.push(deliveries.length);
      // line 0 invents a six (rejected); the rest are honest
      return {
        lines: deliveries.map((d, i) => ({ id: d.id, text: i === 0 ? `SIX!!! ${d.batter} goes huge` : `${d.bowler} to ${d.batter}, ${d.result.startsWith('WICKET') ? 'a wicket falls! OUT!' : d.result === 'SIX' ? 'a massive six!' : d.result === 'FOUR' ? 'four runs to the fence' : d.result.startsWith('wide') ? 'called wide' : d.result.startsWith('no-ball') ? 'no-ball called' : d.result.includes('leg bye') ? 'leg bye taken' : d.result.includes('bye') ? 'bye taken' : 'played carefully'}.` })).reverse(), // order must not matter: lines are matched by id
      };
    },
  };
  const hub = { broadcast() {} };
  const com = createCommentary({ provider: fake, hub, registry: t.registry });
  await com.load();
  const job = com.nextJob();
  assert.ok(job.balls.length >= 6 && job.balls.every((b) => b.over === job.balls[0].over));
  await com.generate(job);
  assert.equal(calls.length, 1, 'one request for the whole over');
  const stored = await col.commentary().find({ scriptId: job.scriptId }).toArray();
  const ai = stored.filter((d) => d.source === 'ai');
  assert.ok(ai.length >= job.balls.length - 1, `ai lines stored: ${ai.length}`);
  const first = job.balls[0];
  if (first.batRuns !== 6) {
    assert.equal(com.lineFor({ ...first }).source, 'template', 'invented six was rejected');
    await com.generate(job); // second attempt: still invalid -> template stored
    const doc = await col.commentary().findOne({ scriptId: job.scriptId, idx: first.idx });
    assert.equal(doc.source, 'template');
  }
  // the next job is a different over (no repeated work)
  const next = com.nextJob();
  assert.notEqual(next.k, job.k);
});

test('G2: when an innings ends, a summary with 3 code-computed highlights is broadcast', async () => {
  const admin = await t.api.login(ADMIN);
  await t.api.post('/api/matches/sum-match/simulate', { balls: 1 }, admin);
  const runner = t.registry.get('sum-match');
  const end1 = runner.script.balls.findIndex((b) => b.innings === 1 && b.inningsComplete);
  const c = wsClient(t.url, { matchId: 'sum-match' });
  await c.waitFor((m) => m.type === 'live');
  await t.api.post('/api/matches/sum-match/simulate', { balls: end1 + 1 - runner.idx }, admin);
  const s = await c.waitFor((m) => m.type === 'summary', 5000);
  assert.equal(s.innings, 1);
  assert.equal(s.highlights.length, 3);
  const inn1 = runner.script.balls[end1].score;
  assert.ok(s.text.includes(`${inn1.runs}/${inn1.wickets}`), s.text);
  await c.close();
});

test('seed file: valid AI lines for an unchanged script are copied into the database; others are skipped', async () => {
  const { scriptFingerprint } = await import('../../server/ai/commentary.js');
  const { allScripts } = await import('../../server/match/scripts.js');
  const s = allScripts(20)[1];
  const b0 = s.balls[0];
  const good = `${b0.bowler} to ${b0.batter}${b0.batRuns === 6 ? ', a huge six' : b0.batRuns === 4 ? ', four runs' : ''}${b0.wicket ? ', OUT!' : ''}${b0.extraType === 'wide' ? ', wide' : ''}${b0.extraType === 'noball' ? ', no-ball' : ''}${b0.extraType === 'bye' ? ', bye' : ''}${b0.extraType === 'legbye' ? ', leg bye' : ''}.`;
  const seed = {
    scripts: {
      [s.id]: { fingerprint: scriptFingerprint(s), lines: { 0: good, 1: 'Invented: 99 runs off one ball by Nobody Special' } },
      [allScripts(20)[2].id]: { fingerprint: 'stale-fingerprint', lines: { 0: 'anything at all here' } },
    },
  };
  const com = createCommentary({ provider: null, hub: { broadcast() {} }, registry: t.registry });
  await col.commentary().deleteMany({});
  const n = await com.seedFromFile(seed);
  assert.equal(n, 1, 'only the valid line for the unchanged script');
  const doc = await col.commentary().findOne({ scriptId: s.id, idx: 0 });
  assert.equal(doc.source, 'ai');
  assert.equal(doc.text, good);
  assert.equal(await col.commentary().countDocuments({ scriptId: allScripts(20)[2].id }), 0);
  assert.equal(await com.seedFromFile(seed), 0, 'seeding twice writes nothing');

  // a corrected line in a new release replaces the old one already stored in the live database
  const better = good.replace(' to ', ' runs in to ');
  seed.scripts[s.id].lines[0] = better;
  assert.equal(await com.seedFromFile(seed), 1);
  assert.equal((await col.commentary().findOne({ scriptId: s.id, idx: 0 })).text, better);
});
