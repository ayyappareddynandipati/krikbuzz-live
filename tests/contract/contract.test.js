// Contract tests for the required API. Run against any deployment:
//   BASE_URL=https://your-app.onrender.com ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:contract
// On a deployed link the two tests that post to the demo match (a prediction and chat messages) are
// skipped, because real fans would see them. ALLOW_LIVE_WRITES=1 runs them too.
// Without BASE_URL a local server with an in-memory MongoDB is started.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, wsClient, setup, ADMIN, sleep, seqProblems } from '../helpers.js';

const skip = process.env.BASE_URL && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(`${process.env.BASE_URL}/`) && process.env.ALLOW_LIVE_WRITES !== '1'
  ? 'would leave test data on the live demo match'
  : false;

let base;
let local;
let A;
let admin;

before(async () => {
  if (process.env.BASE_URL) {
    base = process.env.BASE_URL.replace(/\/$/, '');
  } else {
    local = await setup({ SIMULATOR_ENABLED: 'true', BALL_INTERVAL_MS: '500' });
    base = local.url;
  }
  A = api(base);
  admin = await A.login({ email: process.env.ADMIN_EMAIL || ADMIN.email, password: process.env.ADMIN_PASSWORD || ADMIN.password });
});
after(async () => local?.stop());

test('GET /api/health -> { status: "ok" }', async () => {
  const r = await A.get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
});

test('POST /api/auth/signup -> { token, user } and never creates an admin', async () => {
  const email = `contract${Date.now()}${Math.floor(Math.random() * 1e6)}@test.io`;
  const r = await A.post('/api/auth/signup', { email, password: 'password-123', name: 'Contract Fan', role: 'admin' });
  assert.equal(r.status, 201);
  assert.equal(typeof r.body.token, 'string');
  assert.equal(r.body.user.email, email);
  assert.equal(r.body.user.role, 'fan');
  assert.equal(r.body.user.passwordHash, undefined);
  assert.equal((await A.post('/api/auth/signup', { email, password: 'password-123', name: 'Again' })).status, 409);
  assert.equal((await A.post('/api/auth/signup', { email: 'not-an-email', password: 'password-123', name: 'X' })).status, 400);
  assert.equal((await A.post('/api/auth/signup', { email: `s${email}`, password: 'short', name: 'X' })).status, 400);
});

test('POST /api/auth/login -> { token, user }; wrong password 401', async () => {
  const u = await A.signup('Login Fan');
  const r = await A.post('/api/auth/login', { email: u.user.email, password: 'password-123' });
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.token, 'string');
  assert.equal(r.body.user.role, 'fan');
  assert.equal((await A.post('/api/auth/login', { email: u.user.email, password: 'wrong-password' })).status, 401);
  assert.equal((await A.get('/api/auth/me', 'garbage.token.here')).status, 401);
});

test('GET /api/matches lists the always-live demo match', async () => {
  const r = await A.get('/api/matches');
  assert.equal(r.status, 200);
  const demo = r.body.matches.find((m) => m.id === 'demo');
  assert.ok(demo);
  assert.ok(Number.isInteger(demo.seq));
  assert.ok(demo.openPrediction.over >= 1);
});

test('GET /api/matches/:id/balls?since=<seq> -> every ball after seq, in order', async () => {
  const m = (await A.get('/api/matches/demo')).body.match;
  const since = Math.max(0, m.seq - 10);
  const r = await A.get(`/api/matches/demo/balls?since=${since}`);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.balls));
  assert.ok(r.body.balls.length >= Math.min(10, m.seq));
  assert.ok(r.body.balls.every((b) => b.seq > since));
  assert.deepEqual(seqProblems(r.body.balls), []);
  const b = r.body.balls.at(-1);
  for (const k of ['seq', 'innings', 'over', 'runs', 'score']) assert.ok(k in b, `ball has ${k}`);
  assert.ok('runs' in b.score && 'wickets' in b.score && 'overs' in b.score && 'runRate' in b.score);
  assert.equal((await A.get('/api/matches/nope-nope/balls?since=0')).status, 404);
});

test('a new ball arrives at least every 3 seconds (live)', async () => {
  const c = wsClient(base, { matchId: 'demo' });
  await c.waitFor((m) => m.type === 'live', 10000);
  const first = await c.waitFor((m) => m.type === 'ball', 4000);
  const second = await c.waitFor((m) => m.type === 'ball' && m.seq > first.seq, 4000);
  assert.equal(second.seq, first.seq + 1);
  await c.close();
});

test('WS /ws?matchId&since: "type":"ball" with increasing seq; reconnect replays missed balls first', async () => {
  const m = (await A.get('/api/matches/demo')).body.match;
  const since = Math.max(0, m.seq - 5);
  const c = wsClient(base, { matchId: 'demo', since });
  await c.waitFor((x) => x.type === 'live', 10000);
  const replayed = c.balls();
  assert.ok(replayed.length >= Math.min(5, m.seq));
  assert.equal(replayed[0].seq, since + 1);
  assert.deepEqual(seqProblems(replayed), []);
  const last = replayed.at(-1).seq;
  c.ws.terminate();
  await sleep(3500); // miss at least one ball
  const c2 = wsClient(base, { matchId: 'demo', since: last });
  await c2.waitFor((x) => x.type === 'live', 10000);
  const live = await c2.waitFor((x) => x.type === 'ball' && !x.replay, 4000);
  const got = c2.balls();
  assert.equal(got[0].seq, last + 1, 'first ball after reconnect is the one after our last seq');
  assert.deepEqual(seqProblems(got), []);
  assert.ok(got.findIndex((b) => b.seq === live.seq) > got.findIndex((b) => b.replay), 'replayed before live');
  await c2.close();
});

test('POST /api/matches/:id/predictions: auth, validation, 201, duplicate 409, locked 409', { skip }, async () => {
  const u = await A.signup('Predictor');
  assert.equal((await A.post('/api/matches/demo/predictions', { innings: 1, over: 1, bucket: '0-5' })).status, 401);
  assert.equal((await A.post('/api/matches/demo/predictions', { innings: 1, over: 2, bucket: '5-7' }, u.token)).status, 400);
  let open;
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    open = (await A.get('/api/matches/demo')).body.match.openPrediction;
    r = await A.post('/api/matches/demo/predictions', { innings: open.innings, over: open.over, bucket: '6-10' }, u.token);
    if (r.status === 201) break; // 409 only if the over locked between our two calls
  }
  assert.equal(r.status, 201);
  assert.equal(r.body.prediction.bucket, '6-10');
  const dup = await A.post('/api/matches/demo/predictions', { innings: open.innings, over: open.over, bucket: '0-5' }, u.token);
  assert.equal(dup.status, 409);
  // an over that has already started is locked
  const cur = (await A.get('/api/matches/demo')).body.match.lastSix.at(-1);
  const locked = await A.post('/api/matches/demo/predictions', { innings: cur.innings, over: cur.over, bucket: '0-5' }, u.token);
  assert.equal(locked.status, 409);
});

test('GET /api/matches/:id/leaderboard', async () => {
  const r = await A.get('/api/matches/demo/leaderboard');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.leaderboard));
  for (const e of r.body.leaderboard) assert.ok(typeof e.name === 'string' && Number.isInteger(e.points));
});

test('POST /api/matches/:id/chat: 201 clean, 422 abuse, 429 after 5 in 10 s', { skip }, async () => {
  const u = await A.signup('Chatty');
  assert.equal((await A.post('/api/matches/demo/chat', { text: 'hi' })).status, 401);
  const ok = await A.post('/api/matches/demo/chat', { text: 'What a killer shot!' }, u.token);
  assert.equal(ok.status, 201);
  const bad = await A.post('/api/matches/demo/chat', { text: 'you f u c k i n g idiot' }, u.token);
  assert.equal(bad.status, 422);
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await A.post('/api/matches/demo/chat', { text: `cheer ${i}` }, u.token)).status);
  assert.ok(statuses.includes(429), `got ${statuses}`);
});

test('POST /api/matches/:id/ask -> { answer }', async () => {
  const r = await A.post('/api/matches/demo/ask', { question: 'Who is the top scorer?' });
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.answer, 'string');
  assert.ok(r.body.answer.length > 5);
  const no = await A.post('/api/matches/demo/ask', { question: 'Who will win the match?' });
  assert.equal(no.status, 200);
  assert.equal(no.body.refused, true);
});

test('POST /api/matches/:id/simulate is admin only', async () => {
  const fan = await A.signup('NotAdmin');
  assert.equal((await A.post('/api/matches/contract-sandbox/simulate', { balls: 1 })).status, 401);
  assert.equal((await A.post('/api/matches/contract-sandbox/simulate', { balls: 1 }, fan.token)).status, 403);
  const r = await A.post('/api/matches/contract-sandbox/simulate', { balls: 3 }, admin);
  assert.equal(r.status, 200);
  assert.ok(r.body.seq >= 3);
});
