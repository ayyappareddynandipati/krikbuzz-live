// The browser's live feed, with a pretend WebSocket and a pretend REST API.
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFeed } from '../../client/src/lib/feed.js';

let sockets;
let saved; // balls the pretend server has
let requests;
let restWorks;
let feed;
const realFetch = globalThis.fetch;
const realWebSocket = globalThis.WebSocket;
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

const balls = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ type: 'ball', seq: from + i }));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function pass(ms) {
  for (let t = 0; t < ms; t += 500) {
    mock.timers.tick(500);
    await settle();
  }
}

class FakeWebSocket {
  constructor() { this.readyState = 0; sockets.push(this); }
  close() { if (this.readyState < 3) { this.readyState = 3; this.onclose?.(); } }
  say(m) { this.readyState = 1; this.onmessage({ data: JSON.stringify(m) }); }
}

function start(initialSeq) {
  const seen = { balls: [], states: [] };
  feed = createFeed({ matchId: 'demo', initialSeq, onBall: (b) => seen.balls.push(b.seq), onStatus: (s) => seen.states.push(s.state) });
  return seen;
}

beforeEach(() => {
  sockets = [];
  saved = [];
  requests = 0;
  restWorks = true;
  mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.WebSocket = FakeWebSocket;
  globalThis.location = { protocol: 'https:', host: 'test' };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
  globalThis.fetch = async (url) => {
    requests++;
    if (!restWorks) throw new Error('network');
    const since = Number(new URL(url, 'https://test').searchParams.get('since'));
    return { ok: true, json: async () => ({ balls: saved.filter((b) => b.seq > since), latestSeq: saved.at(-1)?.seq ?? 0 }) };
  };
});

afterEach(() => {
  feed.stop();
  mock.timers.reset();
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realWebSocket;
  Object.defineProperty(globalThis, 'navigator', realNavigator);
  delete globalThis.location;
  delete globalThis.window;
});

test('the score keeps moving when the WebSocket never connects', async () => {
  const seen = start(10);
  sockets[0].close();
  saved = balls(1, 12);
  await pass(3000);
  assert.deepEqual(seen.balls, [11, 12]);
  assert.equal(seen.states.at(-1), 'polling');
  saved = balls(1, 14);
  await pass(3000);
  assert.deepEqual(seen.balls, [11, 12, 13, 14]);
});

test('a WebSocket that hangs without an answer is polled around, then retried', async () => {
  const seen = start(10);
  saved = balls(1, 11);
  await pass(3000);
  assert.deepEqual(seen.balls, [11]);
  await pass(11000);
  assert.ok(sockets.length >= 2);
});

test('polling stops when the WebSocket is live, and no ball is shown twice', async () => {
  const seen = start(10);
  sockets[0].close();
  saved = balls(1, 12);
  await pass(3000);
  for (const b of balls(11, 13)) sockets.at(-1).say(b);
  sockets.at(-1).say({ type: 'live', seq: 13 });
  const before = requests;
  await pass(6000);
  assert.equal(requests, before);
  assert.deepEqual(seen.balls, [11, 12, 13]);
  assert.equal(seen.states.at(-1), 'live');
});

test('when REST fails too, it says reconnecting and recovers later', async () => {
  const seen = start(10);
  sockets[0].close();
  restWorks = false;
  await pass(3000);
  assert.ok(!seen.states.includes('polling'));
  restWorks = true;
  saved = balls(1, 11);
  await pass(3000);
  assert.deepEqual(seen.balls, [11]);
  assert.equal(seen.states.at(-1), 'polling');
});

test('a gap in the live balls is filled once, in order', async () => {
  const seen = start(10);
  sockets[0].say({ type: 'live', seq: 10 });
  saved = balls(1, 13);
  sockets[0].say({ type: 'ball', seq: 13 });
  await settle();
  assert.deepEqual(seen.balls, [11, 12, 13]);
  assert.equal(requests, 1);
});

test('missed balls that the server no longer keeps do not cause endless requests', async () => {
  const seen = start(10);
  saved = balls(500, 700);
  sockets[0].say({ type: 'live', seq: 10 });
  sockets[0].say({ type: 'ball', seq: 700 });
  await settle();
  await settle();
  assert.equal(requests, 1);
  assert.equal(seen.balls.at(-1), 700);
  assert.equal(seen.balls.length, 80);
});

test('replay after a long time away starts at the oldest ball the server has', async () => {
  const seen = start(10);
  sockets[0].say({ type: 'hello', seq: 502 });
  sockets[0].say({ type: 'gap', requestedSince: 10, oldestSeq: 500 });
  for (const b of balls(500, 502)) sockets[0].say(b);
  sockets[0].say({ type: 'live', seq: 502 });
  assert.deepEqual(seen.balls, [500, 501, 502]);
  assert.equal(requests, 0);
});
