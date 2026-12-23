// One safe way to know who is calling, used by the WebSocket limit and every Express limit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { setup } from '../helpers.js';

let t;
before(async () => {
  // RENDER=true is what Render sets by itself: only there do we believe Cloudflare's header
  t = await setup({ RENDER: 'true', MAX_WS_PER_IP: '2', ASK_LIMIT_PER_MIN: '3', AUTH_LIMIT_PER_15MIN: '4' });
});
after(async () => t.stop());

/** Opens /ws with the given headers: resolves to the socket, or to the HTTP status that refused it. */
function open(headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${t.url.replace('http', 'ws')}/ws?matchId=demo`, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.once('error', reject);
  });
}

test('WebSocket limit: a new fake X-Forwarded-For per connection does not get past it', async () => {
  const from = (fake) => open({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': `${fake}, 203.0.113.7, 10.24.1.1` });
  const a = await from('1.1.1.1');
  const b = await from('2.2.2.2');
  assert.equal(await from('3.3.3.3'), 429, 'third socket from the same real visitor');
  const other = await open({ 'cf-connecting-ip': '203.0.113.8', 'x-forwarded-for': '203.0.113.8, 10.24.1.1' });
  assert.ok(other instanceof WebSocket, 'a different visitor behind the same proxy still gets in');
  for (const ws of [a, b, other]) ws.terminate();
});

const post = (path, headers, body) => fetch(t.url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then((r) => r.status);

test('auth limit: counts each real visitor, not the proxy and not the fake header', async () => {
  const login = (ip, i) => post('/api/auth/login', { 'cf-connecting-ip': ip, 'x-forwarded-for': `9.9.9.${i}, ${ip}, 10.24.1.${i}` }, { email: 'x@test.io', password: 'nope-nope' });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push(await login('203.0.113.20', i));
  assert.deepEqual(codes, [401, 401, 401, 401, 429]);
  assert.equal(await login('203.0.113.21', 1), 401, 'another visitor is not affected');
});

test('Ask limit: made-up Authorization headers do not give a new allowance', async () => {
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push(await post('/api/matches/demo/ask', { 'cf-connecting-ip': '203.0.113.30', authorization: `Bearer fake-${i}` }, { question: 'score?' }));
  assert.deepEqual(codes, [200, 200, 200, 429]);
});

test('clientIp: ignores the Cloudflare header when not on Render, and ignores garbage values', async () => {
  const { clientIp } = await import('../../server/lib/client-ip.js');
  const req = (h) => ({ headers: h, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(clientIp(req({ 'cf-connecting-ip': '203.0.113.7' }), true), '203.0.113.7');
  assert.equal(clientIp(req({ 'cf-connecting-ip': 'not-an-ip' }), true), '127.0.0.1');
  assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4' }), true), '127.0.0.1');
  assert.equal(clientIp(req({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '1.2.3.4' }), false), '127.0.0.1');
});
