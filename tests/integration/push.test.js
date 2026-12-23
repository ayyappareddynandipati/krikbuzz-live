import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateVAPIDKeys } from 'web-push';
import { setup, ADMIN, sleep } from '../helpers.js';

const keys = generateVAPIDKeys();
let t;
const sent = [];
before(async () => {
  t = await setup({ VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey });
  // stub the network call: record what would be pushed
  const { pushTransport } = await import('../../server/extras/push.js');
  pushTransport.send = async (sub, payload) => {
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
    return { statusCode: 201 };
  };
});
after(async () => t.stop());

test('push: key, subscribe validation, and a notification for every demo wicket', async () => {
  const k = await t.api.get('/api/matches/demo/push/key');
  assert.equal(k.status, 200);
  assert.equal(k.body.publicKey, keys.publicKey);
  const bad = await t.api.post('/api/matches/demo/push/subscribe', { subscription: { endpoint: 'http://insecure', keys: { p256dh: 'x', auth: 'y' } } });
  assert.equal(bad.status, 400);
  const ok = await t.api.post('/api/matches/demo/push/subscribe', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } } });
  assert.equal(ok.status, 201);

  const admin = await t.api.login(ADMIN);
  const runner = t.registry.get('demo');
  const firstWicket = runner.script.balls.findIndex((b, i) => i >= runner.idx && b.wicket);
  for (let left = firstWicket + 1 - runner.idx; left > 0; left -= 12) {
    await t.api.post('/api/matches/demo/simulate', { balls: Math.min(12, left) }, admin);
  }
  await sleep(300);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.title, /^Wicket!/);
  assert.equal(sent[0].endpoint, 'https://push.example/abc');
});
