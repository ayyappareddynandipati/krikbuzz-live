// G1: scale the WebSocket hub across instances with Redis pub/sub.
// Only active when REDIS_URL is set; otherwise the app runs as one instance.
//
//  - Every realtime message (ball, commentary, chat, leaderboard...) is PUBLISHED to one Redis
//    channel. Every instance (including the publisher) receives it and sends it to its own fans.
//  - Exactly one instance is the simulator LEADER (Redis lock with a TTL, renewed every 3 s).
//    Only the leader bowls balls and runs the side effects (scoring, commentary, summaries).
//    If it dies, its lock expires and another instance takes over, resuming from MongoDB.
//  - Followers apply leader balls to their in-memory match state, so snapshots and the
//    prediction lock stay correct on every instance.
import { createClient } from 'redis';

const CHANNEL = 'krikbuzz:realtime';
const LEADER_KEY = 'krikbuzz:simulator-leader';
// extend the lock only if we still own it (atomic)
const RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export async function createBus({ url, instanceId, onMessage }) {
  const pub = createClient({ url });
  const sub = pub.duplicate();
  pub.on('error', (e) => console.error('[redis] pub', e.message));
  sub.on('error', (e) => console.error('[redis] sub', e.message));
  await Promise.all([pub.connect(), sub.connect()]);
  await sub.subscribe(CHANNEL, (raw) => {
    try {
      onMessage(JSON.parse(raw));
    } catch (e) {
      console.error('[redis] bad message', e.message);
    }
  });

  return {
    publish: (msg) => pub.publish(CHANNEL, JSON.stringify({ ...msg, from: instanceId })).catch((e) => console.error('[redis] publish failed', e.message)),
    pub,
    async close() {
      await sub.quit().catch(() => {});
      await pub.quit().catch(() => {});
    },
  };
}

export function createLeaderElection({ client, instanceId, onChange, ttlMs = 10000, everyMs = 3000 }) {
  let leader = false;
  let timer = null;

  async function tick() {
    try {
      if (leader) {
        const ok = await client.eval(RENEW, { keys: [LEADER_KEY], arguments: [instanceId, String(ttlMs)] });
        if (!ok) set(false);
      } else {
        const r = await client.set(LEADER_KEY, instanceId, { condition: 'NX', expiration: { type: 'PX', value: ttlMs } });
        if (r === 'OK') set(true);
      }
    } catch (e) {
      console.error('[leader] check failed', e.message);
      if (leader) set(false); // can't prove we own the lock: stop bowling
    }
  }

  function set(v) {
    if (v === leader) return;
    leader = v;
    console.log(`[leader] ${process.env.INSTANCE_ID || instanceId} is ${v ? 'now the simulator leader' : 'a follower'}`);
    onChange(v);
  }

  return {
    async start() {
      await tick();
      timer = setInterval(tick, everyMs);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      if (leader) await client.eval(RELEASE, { keys: [LEADER_KEY], arguments: [instanceId] }).catch(() => {});
      leader = false;
    },
    isLeader: () => leader,
  };
}
