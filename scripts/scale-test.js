// G1 proof: two server instances + Redis pub/sub + one simulator leader.
//   1. start instance A (:4101) and B (:4102) with the same MongoDB and Redis
//   2. fans on both instances must get the same balls, in order, no gaps/duplicates
//   3. exactly one instance is the leader
//   4. kill the leader: the other takes over; fans on the survivor see seq continue with no gap
// Usage: REDIS_URL=redis://localhost:6379 MONGODB_URI=mongodb://127.0.0.1:27018/ node scripts/scale-test.js
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27018/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startInstance(name, port) {
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, SKIP_DOTENV: '1', PORT: String(port), INSTANCE_ID: name, REDIS_URL, MONGODB_URI, MONGODB_DB: 'krikbuzz_scale', JWT_SECRET: 'scale-test-secret-'.padEnd(48, 'x'), AI_ENABLED: 'false', BALL_INTERVAL_MS: '1000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`  [${name}] ${d}`));
  child.stderr.on('data', (d) => process.stdout.write(`  [${name}!] ${d}`));
  return { name, port, child, url: `http://localhost:${port}` };
}

async function waitHealthy(inst) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${inst.url}/api/health`).then((x) => x.json());
      if (r.status === 'ok') return r;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error(`${inst.name} did not start`);
}

function fan(inst) {
  const seqs = [];
  const ws = new WebSocket(`${inst.url.replace('http', 'ws')}/ws?matchId=demo`);
  ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'ball') seqs.push(m.seq);
  });
  return { seqs, ws };
}

function problems(seqs) {
  const out = [];
  for (let i = 1; i < seqs.length; i++) if (seqs[i] !== seqs[i - 1] + 1) out.push(`${seqs[i - 1]}->${seqs[i]}`);
  return out;
}

const A = startInstance('A', 4101);
await waitHealthy(A);
const B = startInstance('B', 4102);
await waitHealthy(B);
await sleep(2000);
const fansA = [fan(A), fan(A)];
const fansB = [fan(B), fan(B)];
await sleep(8000);

const hA = await fetch(`${A.url}/api/health`).then((r) => r.json());
const hB = await fetch(`${B.url}/api/health`).then((r) => r.json());
const leaders = [hA, hB].filter((h) => h.scale.leader).map((h) => h.instance);
console.log('leaders:', leaders, 'seq A/B:', hA.demo.seq, hB.demo.seq);
const common = fansA[0].seqs.filter((s) => fansB[0].seqs.includes(s));
const report = {
  oneLeader: leaders.length === 1,
  ballsSeenA: fansA[0].seqs.length,
  ballsSeenB: fansB[0].seqs.length,
  sameBallsOnBoth: common.length >= Math.min(fansA[0].seqs.length, fansB[0].seqs.length) - 1,
  gapsBeforeFailover: [...fansA, ...fansB].flatMap((f) => problems(f.seqs)),
};

// failover: kill the leader
const leader = leaders[0] === 'A' ? A : B;
const survivor = leader === A ? B : A;
const survivorFans = leader === A ? fansB : fansA;
const before = survivorFans[0].seqs.at(-1);
console.log(`killing leader ${leader.name} at seq ${before}`);
leader.child.kill('SIGKILL');
await sleep(16000); // lock TTL 10 s + a few balls
const hS = await fetch(`${survivor.url}/api/health`).then((r) => r.json());
const after = survivorFans[0].seqs.filter((s) => s > before);
report.survivorBecameLeader = hS.scale.leader;
report.ballsAfterFailover = after.length;
report.gapsOnSurvivor = survivorFans.flatMap((f) => problems(f.seqs));

for (const f of [...fansA, ...fansB]) f.ws.terminate();
survivor.child.kill('SIGTERM');
console.log(JSON.stringify(report, null, 2));
const pass = report.oneLeader && report.sameBallsOnBoth && report.gapsBeforeFailover.length === 0 && report.survivorBecameLeader && report.ballsAfterFailover > 0 && report.gapsOnSurvivor.length === 0;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
