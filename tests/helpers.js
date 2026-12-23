// Test helpers: an in-memory MongoDB + the real server on a random port.
// Env must be set BEFORE the server modules are imported (config reads it once).
import { MongoMemoryServer } from 'mongodb-memory-server';
import WebSocket from 'ws';

export const FAN = { email: 'fan@krikbuzz.test', password: 'fan-pass-123' };
export const ADMIN = { email: 'admin@krikbuzz.test', password: 'admin-pass-123' };

export function testEnv(extra = {}) {
  Object.assign(process.env, {
    SKIP_DOTENV: '1',
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-'.padEnd(48, 'x'),
    SEED_FAN_PASSWORD: FAN.password,
    SEED_ADMIN_PASSWORD: ADMIN.password,
    AI_ENABLED: 'false',
    GROQ_API_KEY: '',
    SIMULATOR_ENABLED: 'false',
    COMMENTARY_SEED_FILE: 'none',
    COMMENTARY_WARMUP: 'false',
    ...extra,
  });
}

export async function startMongo() {
  return MongoMemoryServer.create();
}

export async function startApp(mongod, opts = {}) {
  const { startServer } = await import('../server/server.js');
  const { modules } = await import('../server/modules.js');
  return startServer({ port: 0, mongoUri: mongod.getUri(), dbName: 'test', quiet: true, modules, ...opts });
}

/** Full setup for one test file. */
export async function setup(env = {}) {
  testEnv(env);
  const mongod = await startMongo();
  const app = await startApp(mongod);
  return {
    ...app,
    mongod,
    api: api(app.url),
    async stop() {
      await app.close();
      await mongod.stop();
    },
  };
}

export function api(base) {
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  return {
    get: (p, t) => call('GET', p, null, t),
    post: (p, b, t) => call('POST', p, b ?? {}, t),
    del: (p, t) => call('DELETE', p, null, t),
    async login(user) {
      const r = await call('POST', '/api/auth/login', user);
      if (r.status !== 200) throw new Error(`login failed ${r.status} ${r.text}`);
      return r.body.token;
    },
    async signup(name = 'Fan') {
      const email = `${name.toLowerCase().replace(/\W/g, '')}${Date.now()}${Math.floor(Math.random() * 1e6)}@test.io`;
      const r = await call('POST', '/api/auth/signup', { email, password: 'password-123', name });
      if (r.status !== 201) throw new Error(`signup failed ${r.status} ${r.text}`);
      return r.body;
    },
  };
}

/** Opens a WebSocket and records every message. */
export function wsClient(base, query) {
  const url = base.replace(/^http/, 'ws') + '/ws?' + new URLSearchParams(query).toString();
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    m._recvAt = Date.now();
    messages.push(m);
    for (const w of [...waiters]) if (w.pred(m)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(m);
    }
  });
  const opened = new Promise((res, rej) => {
    ws.once('open', res);
    ws.once('error', rej);
  });
  return {
    ws,
    messages,
    opened,
    balls: () => messages.filter((m) => m.type === 'ball'),
    waitFor(pred, ms = 5000) {
      const hit = messages.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('waitFor timeout')), ms).unref();
      });
    },
    close: () => new Promise((r) => {
      if (ws.readyState === WebSocket.CLOSED) return r();
      ws.once('close', r);
      ws.close();
    }),
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Asserts balls are exactly consecutive seqs. Returns a description of problems. */
export function seqProblems(balls, from, to) {
  const seqs = balls.map((b) => b.seq);
  const problems = [];
  for (let i = 1; i < seqs.length; i++) {
    if (seqs[i] === seqs[i - 1]) problems.push(`duplicate ${seqs[i]}`);
    else if (seqs[i] < seqs[i - 1]) problems.push(`out of order ${seqs[i - 1]} -> ${seqs[i]}`);
    else if (seqs[i] !== seqs[i - 1] + 1) problems.push(`gap ${seqs[i - 1]} -> ${seqs[i]}`);
  }
  if (from != null && seqs[0] !== from) problems.push(`first ${seqs[0]} expected ${from}`);
  if (to != null && seqs.at(-1) !== to) problems.push(`last ${seqs.at(-1)} expected ${to}`);
  return problems;
}
