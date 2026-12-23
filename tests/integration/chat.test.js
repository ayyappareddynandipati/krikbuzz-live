import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, ADMIN, wsClient, sleep } from '../helpers.js';

let t;
before(async () => {
  t = await setup();
  const admin = await t.api.login(ADMIN);
  await t.api.post('/api/matches/chat-room/simulate', { balls: 1 }, admin);
});
after(async () => t.stop());

test('chat is realtime: a clean message is saved, broadcast and listed', async () => {
  const u = await t.api.signup('Chatter');
  const c = wsClient(t.url, { matchId: 'chat-room' });
  await c.waitFor((m) => m.type === 'live');
  const r = await t.api.post('/api/matches/chat-room/chat', { text: '  killer shot!  ' }, u.token);
  assert.equal(r.status, 201);
  assert.equal(r.body.message.text, 'killer shot!');
  const msg = await c.waitFor((m) => m.type === 'chat');
  assert.equal(msg.message.text, 'killer shot!');
  assert.equal(msg.message.name, 'Chatter');
  assert.equal(msg.message.userId, undefined, 'no internal ids leaked');
  const list = await t.api.get('/api/matches/chat-room/chat');
  assert.equal(list.body.messages.at(-1).text, 'killer shot!');
  await c.close();
});

test('abuse gets 422 and is never broadcast', async () => {
  const u = await t.api.signup('Abuser');
  const c = wsClient(t.url, { matchId: 'chat-room' });
  await c.waitFor((m) => m.type === 'live');
  for (const text of ['madarchod umpire', 'f u c k you', 'तू चूतिया है']) {
    const r = await t.api.post('/api/matches/chat-room/chat', { text }, u.token);
    assert.equal(r.status, 422, text);
    assert.equal(r.body.code, 'blocked');
  }
  await sleep(200);
  assert.equal(c.messages.filter((m) => m.type === 'chat').length, 0);
  await c.close();
});

test('rate limit: 6th message within 10 s gets 429 with Retry-After', async () => {
  const u = await t.api.signup('Spammer');
  const results = [];
  for (let i = 0; i < 6; i++) results.push(await t.api.post('/api/matches/chat-room/chat', { text: `msg ${i}` }, u.token));
  assert.deepEqual(results.map((r) => r.status), [201, 201, 201, 201, 201, 429]);
  assert.ok(Number(results[5].headers.get('retry-after')) >= 1);
  // another user is not affected
  const other = await t.api.signup('Other');
  assert.equal((await t.api.post('/api/matches/chat-room/chat', { text: 'hello' }, other.token)).status, 201);
});

test('validation: empty, too long, needs login', async () => {
  const u = await t.api.signup('Val');
  assert.equal((await t.api.post('/api/matches/chat-room/chat', { text: '   ' }, u.token)).status, 400);
  assert.equal((await t.api.post('/api/matches/chat-room/chat', { text: 'x'.repeat(281) }, u.token)).status, 400);
  assert.equal((await t.api.post('/api/matches/chat-room/chat', { text: 'hi' })).status, 401);
});

test('HTML is stored as plain text (rendered escaped by the UI)', async () => {
  const u = await t.api.signup('Html');
  const r = await t.api.post('/api/matches/chat-room/chat', { text: '<img src=x onerror=alert(1)> nice six' }, u.token);
  assert.equal(r.status, 201);
  assert.equal(r.headers.get('content-type').startsWith('application/json'), true);
});
