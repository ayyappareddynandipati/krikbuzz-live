// WebSocket hub at /ws?matchId=<id>&since=<seq>
//
// Replay without gaps or duplicates (the important race):
//   1. The client joins its match room in "replaying" mode. From this moment
//      every live message for that match is BUFFERED for it, not sent.
//   2. We load all balls with seq > since from MongoDB and send them in order.
//   3. We flush the buffer, skipping any ball with seq <= the last seq sent.
//   4. The client switches to "live".
// A ball is always saved before it is broadcast, so any ball is either in the
// DB query (saved before step 2 started) or in the buffer (broadcast after
// step 1), or both (deduplicated by seq). Node is single-threaded, so step 3
// and 4 happen with no live message in between.
import { WebSocketServer } from 'ws';
import { config } from '../config.js';

const MAX_REPLAY = 3000;
// A full replay (3 loops, ~760 balls x ~0.7 KB) is ~0.6 MB, so the cut-off must sit well above it.
const SLOW_CLIENT_BYTES = 4 * 1024 * 1024; // 4 MB queued => client is too slow, drop it
const HEARTBEAT_MS = 20000;

export class Hub {
  constructor({ registry, loadBallsSince, decorateBall }) {
    this.registry = registry;
    this.loadBallsSince = loadBallsSince; // async (matchId, since, limit) => balls[]
    this.decorateBall = decorateBall || ((b) => b); // adds cached commentary on replay
    this.rooms = new Map(); // matchId -> Set<client>
    this.perIp = new Map();
    this.stats = { connections: 0, totalConnections: 0, dropsSlow: 0, dropsDead: 0, messagesSent: 0 };
  }

  attach(server) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024, perMessageDeflate: false });
    server.on('upgrade', (req, socket, head) => {
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        return socket.destroy();
      }
      if (url.pathname !== '/ws') return socket.destroy();
      const ip = clientIp(req);
      if ((this.perIp.get(ip) || 0) >= config.maxWsPerIp) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        return socket.destroy();
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, url, ip));
    });
    this.heartbeat = setInterval(() => this.checkHeartbeats(), HEARTBEAT_MS);
    this.heartbeat.unref();
    return this;
  }

  close() {
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) for (const c of room) c.ws.terminate();
    this.wss?.close();
  }

  async onConnection(ws, url, ip) {
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceRaw = url.searchParams.get('since');
    const runner = this.registry.get(matchId);
    if (!runner) {
      ws.send(JSON.stringify({ type: 'error', code: 'unknown_match', message: `No match ${matchId}` }));
      return ws.close(4404, 'unknown match');
    }

    const hasSince = sinceRaw !== null && sinceRaw !== '' && /^\d+$/.test(sinceRaw);
    let since = hasSince ? Number(sinceRaw) : runner.seq;
    if (since > runner.seq) since = runner.seq; // client from the future (old DB): resync to now

    const client = { ws, ip, matchId, lastSeq: since, live: false, buffer: [], alive: true };
    this.join(client);
    ws.on('pong', () => (client.alive = true));
    ws.on('message', (data) => this.onMessage(client, data));
    ws.on('close', () => this.leave(client));
    ws.on('error', () => this.leave(client));

    this.sendRaw(client, JSON.stringify({
      type: 'hello', matchId, seq: runner.seq, since, oldestSeq: runner.oldestSeq, serverTime: Date.now(),
    }));

    try {
      if (since < runner.seq) {
        if (runner.oldestSeq != null && since < runner.oldestSeq - 1) {
          // Older balls were pruned (we keep only recent loops). Tell the client honestly.
          this.sendRaw(client, JSON.stringify({ type: 'gap', requestedSince: since, oldestSeq: runner.oldestSeq }));
        }
        const balls = await this.loadBallsSince(matchId, since, MAX_REPLAY);
        for (const b of balls) this.sendBall(client, this.decorateBall(b), true);
      }
    } catch (e) {
      console.error('[hub] replay failed', e.message);
      this.sendRaw(client, JSON.stringify({ type: 'error', code: 'replay_failed', message: 'Replay failed, please reconnect' }));
      return ws.close(1011, 'replay failed');
    }
    // flush everything that arrived during the replay, in order, skipping duplicates
    for (const item of client.buffer) {
      if (item.ball) this.sendBall(client, item.ball, false);
      else this.sendRaw(client, item.raw);
    }
    client.buffer = null;
    client.live = true;
    this.sendRaw(client, JSON.stringify({ type: 'live', seq: client.lastSeq }));
  }

  onMessage(client, data) {
    let msg;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg?.type === 'ping') this.sendRaw(client, JSON.stringify({ type: 'pong', t: msg.t ?? null, serverTime: Date.now() }));
  }

  join(client) {
    if (!this.rooms.has(client.matchId)) this.rooms.set(client.matchId, new Set());
    this.rooms.get(client.matchId).add(client);
    this.perIp.set(client.ip, (this.perIp.get(client.ip) || 0) + 1);
    this.stats.connections++;
    this.stats.totalConnections++;
  }

  leave(client) {
    const room = this.rooms.get(client.matchId);
    if (!room?.delete(client)) return;
    const n = (this.perIp.get(client.ip) || 1) - 1;
    if (n <= 0) this.perIp.delete(client.ip);
    else this.perIp.set(client.ip, n);
    this.stats.connections--;
  }

  /** Sends a ball if it is newer than what this client already has. */
  sendBall(client, ball, fromReplay, raw) {
    if (ball.seq <= client.lastSeq) return; // duplicate
    client.lastSeq = ball.seq;
    this.sendRaw(client, raw || JSON.stringify(fromReplay ? { ...ball, replay: true } : ball));
  }

  sendRaw(client, str) {
    const ws = client.ws;
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > SLOW_CLIENT_BYTES) {
      // Slow client: drop it. It will reconnect with its last seq and replay.
      this.stats.dropsSlow++;
      ws.terminate();
      return this.leave(client);
    }
    ws.send(str);
    this.stats.messagesSent++;
  }

  /** Fan out a saved ball to every fan of the match. Serialised once. */
  broadcastBall(ball) {
    const room = this.rooms.get(ball.matchId);
    if (!room) return;
    const raw = JSON.stringify(ball);
    for (const c of room) {
      if (!c.live) c.buffer.push({ ball });
      else this.sendBall(c, ball, false, raw);
    }
  }

  /** Any other realtime message (commentary, chat, leaderboard...). */
  broadcast(matchId, msg) {
    const room = this.rooms.get(matchId);
    if (!room) return;
    const raw = JSON.stringify(msg);
    for (const c of room) {
      if (!c.live) c.buffer.push({ raw });
      else this.sendRaw(c, raw);
    }
  }

  checkHeartbeats() {
    for (const room of this.rooms.values()) {
      for (const c of room) {
        if (!c.alive) {
          this.stats.dropsDead++;
          c.ws.terminate();
          this.leave(c);
          continue;
        }
        c.alive = false;
        try {
          c.ws.ping();
        } catch {
          /* closed */
        }
      }
    }
  }

  count(matchId) {
    return this.rooms.get(matchId)?.size || 0;
  }
}

export function clientIp(req) {
  // Behind Render's proxy the real client IP is the first X-Forwarded-For entry.
  const xff = req.headers['x-forwarded-for'];
  if (config.trustProxy && xff) return String(xff).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}
