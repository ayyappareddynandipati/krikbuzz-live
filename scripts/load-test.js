// 50-client realtime test (what the judges run, plus forced disconnects).
// Usage: node scripts/load-test.js --url https://your-app.onrender.com --clients 50 --seconds 60 [--chaos]
//   --chaos  every client randomly drops its connection and reconnects with its last seq
// Reports missing / duplicate / out-of-order balls and delivery delay,
// corrected for the clock difference between this machine and the server.
import WebSocket from 'ws';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, []),
);
const BASE = String(args.url || process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const N = Number(args.clients || 50);
const SECONDS = Number(args.seconds || 60);
const CHAOS = !!args.chaos;
const MATCH = args.match || 'demo';

async function clockOffset() {
  // offset = serverTime - localTime, from the sample with the smallest round trip
  let best = null;
  for (let i = 0; i < 7; i++) {
    const t0 = Date.now();
    const r = await fetch(`${BASE}/api/health`).then((x) => x.json());
    const t1 = Date.now();
    const rtt = t1 - t0;
    const off = r.time - (t0 + t1) / 2;
    if (!best || rtt < best.rtt) best = { rtt, off };
  }
  return best;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function makeClient(id, offset) {
  const c = { id, seqs: [], lastSeq: null, firstSeq: null, delays: [], dups: 0, outOfOrder: 0, gapsLive: 0, reconnects: 0, ws: null, closed: false };
  const connect = () => {
    const q = new URLSearchParams({ matchId: MATCH });
    if (c.lastSeq != null) q.set('since', String(c.lastSeq));
    const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?${q}`);
    c.ws = ws;
    ws.on('message', (d) => {
      const now = Date.now();
      const m = JSON.parse(String(d));
      if (m.type !== 'ball') return;
      if (c.lastSeq != null && m.seq <= c.lastSeq) {
        if (m.seq === c.lastSeq || c.seqs.includes(m.seq)) c.dups++;
        else c.outOfOrder++;
        return;
      }
      if (c.lastSeq != null && m.seq !== c.lastSeq + 1) c.gapsLive++;
      if (c.firstSeq == null) c.firstSeq = m.seq;
      c.seqs.push(m.seq);
      c.lastSeq = m.seq;
      if (!m.replay) c.delays.push(now + offset - m.ts); // server clock
    });
    ws.on('close', () => {
      if (!c.closed) {
        c.reconnects++;
        setTimeout(connect, 200 + Math.random() * 800);
      }
    });
    ws.on('error', () => {});
  };
  connect();
  if (CHAOS) {
    const chaos = () => {
      if (c.closed) return;
      c.ws?.terminate(); // simulate a network drop
      setTimeout(chaos, 8000 + Math.random() * 12000);
    };
    setTimeout(chaos, 3000 + Math.random() * 10000);
  }
  return c;
}

const { off, rtt } = await clockOffset();
console.log(`target ${BASE}  clients ${N}  seconds ${SECONDS}  chaos ${CHAOS}`);
console.log(`clock offset ${off.toFixed(0)} ms (rtt ${rtt} ms)`);
const clients = [];
for (let i = 0; i < N; i++) clients.push(makeClient(i, off));
await new Promise((r) => setTimeout(r, SECONDS * 1000));
// stop chaos, let everyone catch up to the same final seq
const finalSeq = Math.max(...clients.map((c) => c.lastSeq ?? 0));
const deadline = Date.now() + 8000;
while (Date.now() < deadline && clients.some((c) => (c.lastSeq ?? 0) < finalSeq)) await new Promise((r) => setTimeout(r, 200));
for (const c of clients) {
  c.closed = true;
  c.ws?.close();
}

let missing = 0;
let dups = 0;
let ooo = 0;
const allDelays = [];
for (const c of clients) {
  const got = new Set(c.seqs.filter((s) => s <= finalSeq));
  const expected = c.firstSeq == null ? 0 : finalSeq - c.firstSeq + 1;
  missing += Math.max(0, expected - got.size);
  dups += c.dups;
  ooo += c.outOfOrder;
  allDelays.push(...c.delays);
}
const report = {
  clients: N,
  finalSeq,
  ballsPerClient: Math.round(clients.reduce((s, c) => s + c.seqs.length, 0) / N),
  missing,
  duplicates: dups,
  outOfOrder: ooo,
  reconnects: clients.reduce((s, c) => s + c.reconnects, 0),
  delayMs: { p50: Math.round(percentile(allDelays, 50)), p95: Math.round(percentile(allDelays, 95)), p99: Math.round(percentile(allDelays, 99)), max: Math.round(Math.max(0, ...allDelays)) },
  clockUncertaintyMs: Math.round(rtt / 2),
};
console.log(JSON.stringify(report, null, 2));
const pass = missing === 0 && dups === 0 && ooo === 0 && report.delayMs.max < 1000;
console.log(pass ? 'PASS' : 'FAIL');
process.exit(pass ? 0 : 1);
