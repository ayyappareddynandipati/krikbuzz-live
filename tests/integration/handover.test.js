// Two real server processes on one database, as during a Render deploy: only one may bowl.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { testEnv, startMongo, sleep, seqProblems, wsClient } from '../helpers.js';

const INTERVAL = 500;
let mongod;
let client;
let running = [];

before(async () => {
  testEnv({ SIMULATOR_ENABLED: 'true', BALL_INTERVAL_MS: String(INTERVAL) });
  mongod = await startMongo();
  client = await new MongoClient(mongod.getUri()).connect();
});
afterEach(() => {
  for (const s of running) s.child.kill('SIGKILL');
  running = [];
});
after(async () => {
  await client.close();
  await mongod.stop();
});

/** Starts a server process and waits until it listens. */
function startServer(dbName, port) {
  const child = fork('tests/server-child.js', { silent: true, env: { ...process.env, MONGODB_URI: mongod.getUri(), MONGODB_DB: dbName, PORT: String(port) } });
  const s = { child, url: `http://localhost:${port}`, log: '' };
  running.push(s);
  s.exited = new Promise((r) => child.once('exit', r));
  s.ready = new Promise((resolve, reject) => {
    const onData = (d) => {
      s.log += d;
      if (s.log.includes('listening on')) resolve(s);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', () => reject(new Error(`server exited: ${s.log}`)));
  });
  return s.ready;
}
const health = (s) => fetch(`${s.url}/api/health`).then((r) => r.json());
const ballsIn = (dbName) => client.db(dbName).collection('balls').find({ matchId: 'demo' }).sort({ seq: 1 }).toArray();
const maxGap = (balls) => Math.max(...balls.slice(1).map((b, i) => b.ts - balls[i].ts));

async function assertClean(dbName, servers) {
  for (const s of servers) assert.doesNotMatch(s.log, /tick failed|seq conflict/, s.log);
  const balls = await ballsIn(dbName);
  assert.deepEqual(seqProblems(balls), []);
  return balls;
}

test('two servers starting together: one bowls, fans of both see every ball', async (t) => {
  const [a, b] = await Promise.all([startServer('together', 4311), startServer('together', 4312)]);
  const fans = [a, b].map((s) => wsClient(s.url, { matchId: 'demo', since: 0 }));
  await sleep(6000);
  const h = await Promise.all([health(a), health(b)]);
  assert.equal(h.filter((x) => x.scale.leader).length, 1, 'exactly one leader');
  assert.deepEqual(h.map((x) => x.demo.errors), [0, 0]);
  const balls = await assertClean('together', [a, b]);
  for (const f of fans) {
    assert.deepEqual(seqProblems(f.balls(), 1), []);
    assert.ok(balls.at(-1).seq - f.balls().at(-1).seq <= 1, 'a fan of either server is up to date');
    await f.close();
  }
  assert.ok(balls.length >= 8, `${balls.length} balls: one server's pace, not stopped`);
  assert.ok(balls.length <= 16, `${balls.length} balls: not two servers' pace`);
  t.diagnostic(`${balls.length} balls, longest gap ${maxGap(balls)} ms (interval ${INTERVAL} ms)`);
});

test('normal handover (deploy): the new server waits, then continues at once', async (t) => {
  const old = await startServer('deploy', 4313);
  await sleep(1500);
  const next = await startServer('deploy', 4314);
  const fan = wsClient(next.url, { matchId: 'demo', since: 0 });
  await sleep(1500);
  assert.equal((await health(old)).scale.leader, true, 'the old server keeps bowling');
  assert.equal((await health(next)).scale.leader, false);
  old.child.send('SIGTERM');
  assert.equal(await old.exited, 0, 'clean exit');
  await sleep(2500);
  const h = await health(next);
  assert.equal(h.scale.leader, true);
  assert.equal(h.demo.errors, 0);
  const balls = await assertClean('deploy', [old, next]);
  assert.deepEqual(seqProblems(fan.balls(), 1), [], 'a fan on the new server misses nothing');
  await fan.close();
  assert.ok(maxGap(balls) < INTERVAL + 700, `longest gap ${maxGap(balls)} ms`); // 2300 + 700 = 3000 in production
  t.diagnostic(`longest gap ${maxGap(balls)} ms (interval ${INTERVAL} ms)`);
});

test('crash: the other server takes over when the lease runs out', async (t) => {
  const old = await startServer('crash', 4315);
  await sleep(1000);
  const next = await startServer('crash', 4316);
  const fan = wsClient(next.url, { matchId: 'demo', since: 0 });
  await sleep(1000);
  old.child.kill('SIGKILL'); // nothing is released
  await old.exited;
  await sleep(5500);
  const h = await health(next);
  assert.equal(h.scale.leader, true);
  assert.equal(h.demo.errors, 0);
  const balls = await assertClean('crash', [next]);
  assert.deepEqual(seqProblems(fan.balls(), 1), []);
  await fan.close();
  assert.ok(maxGap(balls) < 3000 + 250 + INTERVAL + 500, `longest gap ${maxGap(balls)} ms`); // lease + poll + interval
  t.diagnostic(`longest gap ${maxGap(balls)} ms (lease 3000 ms)`);
});
