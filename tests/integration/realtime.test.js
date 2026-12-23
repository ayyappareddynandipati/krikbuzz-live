import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, ADMIN, wsClient, sleep, seqProblems } from '../helpers.js';

let t;
let admin;
before(async () => {
  t = await setup();
  admin = await t.api.login(ADMIN);
});
after(async () => t.stop());

test('replay since=0 then live, in order, no duplicates', async () => {
  const r = await t.api.post('/api/matches/rt-basic/simulate', { balls: 20 }, admin);
  assert.equal(r.status, 200);
  const c = wsClient(t.url, { matchId: 'rt-basic', since: 0 });
  await c.opened;
  await c.waitFor((m) => m.type === 'live');
  assert.equal(c.balls().length, 20);
  await t.api.post('/api/matches/rt-basic/simulate', { balls: 5 }, admin);
  await c.waitFor((m) => m.type === 'ball' && m.seq === 25);
  assert.deepEqual(seqProblems(c.balls(), 1, 25), []);
  assert.ok(c.balls().every((b) => b.type === 'ball' && Number.isInteger(b.seq)));
  await c.close();
});

test('replay race: clients joining while balls are being written get every ball exactly once', async () => {
  const id = 'rt-race';
  await t.api.post(`/api/matches/${id}/simulate`, { balls: 5 }, admin);
  const runner = t.registry.get(id);
  const clients = [];
  let writing = true;
  // Writer: bowl balls back-to-back as fast as MongoDB allows.
  const writer = (async () => {
    for (let i = 0; i < 150; i++) await runner.step(1);
    writing = false;
  })();
  // Joiners: connect at random moments with random "since" values (including the current seq).
  while (writing) {
    const since = Math.max(0, runner.seq - Math.floor(Math.random() * 6));
    const c = wsClient(t.url, { matchId: id, since });
    c.since = since;
    clients.push(c);
    await sleep(Math.random() * 15);
  }
  await writer;
  const final = runner.seq;
  for (const c of clients) await c.waitFor((m) => m.type === 'ball' && m.seq === final, 5000).catch(() => {});
  assert.ok(clients.length >= 10, `only ${clients.length} clients joined`);
  for (const c of clients) {
    assert.deepEqual(seqProblems(c.balls(), c.since + 1, final), [], `client since=${c.since}`);
  }
  await Promise.all(clients.map((c) => c.close()));
});

test('reconnect with last seq gets exactly the missed balls, then live', async () => {
  const id = 'rt-reconnect';
  await t.api.post(`/api/matches/${id}/simulate`, { balls: 10 }, admin);
  const a = wsClient(t.url, { matchId: id, since: 0 });
  await a.waitFor((m) => m.type === 'live');
  const lastSeq = a.balls().at(-1).seq;
  a.ws.terminate(); // network drop
  await t.api.post(`/api/matches/${id}/simulate`, { balls: 7 }, admin); // missed while offline
  const b = wsClient(t.url, { matchId: id, since: lastSeq });
  await b.waitFor((m) => m.type === 'live');
  assert.deepEqual(b.balls().map((x) => x.seq), [11, 12, 13, 14, 15, 16, 17]);
  assert.ok(b.balls().every((x) => x.replay === true));
  await t.api.post(`/api/matches/${id}/simulate`, { balls: 1 }, admin);
  const live = await b.waitFor((m) => m.type === 'ball' && m.seq === 18);
  assert.equal(live.replay, undefined);
  await b.close();
});

test('REST balls?since matches the WebSocket replay', async () => {
  const r = await t.api.get('/api/matches/rt-reconnect/balls?since=12');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.balls.map((b) => b.seq), [13, 14, 15, 16, 17, 18]);
  const bad = await t.api.get('/api/matches/rt-reconnect/balls?since=abc');
  assert.equal(bad.status, 400);
});

test('unknown match gets an error and is closed', async () => {
  const c = wsClient(t.url, { matchId: 'nope-not-here', since: 0 });
  const m = await c.waitFor((x) => x.type === 'error');
  assert.equal(m.code, 'unknown_match');
  await c.close();
});

test('200 connections from one IP are accepted', async () => {
  const clients = Array.from({ length: 200 }, () => wsClient(t.url, { matchId: 'rt-basic' }));
  await Promise.all(clients.map((c) => c.opened));
  await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'live')));
  assert.ok(t.hub.count('rt-basic') >= 200);
  await t.api.post('/api/matches/rt-basic/simulate', { balls: 1 }, admin);
  await Promise.all(clients.map((c) => c.waitFor((m) => m.type === 'ball' && m.seq === 26)));
  await Promise.all(clients.map((c) => c.close()));
});
