// The ball simulator. One MatchRunner per match.
//  - "demo" runs by itself: one ball every BALL_INTERVAL_MS (2.3 s) with drift correction,
//    on one server at a time (lease.js).
//  - sandbox matches (any other id) only move when an admin calls /simulate.
// Every ball: assign seq -> SAVE to MongoDB -> emit 'ball' (broadcast, commentary,
// prediction scoring all listen). Nothing here waits for AI.
import { EventEmitter } from 'node:events';
import { col } from '../db.js';
import { config } from '../config.js';
import { getScript, scriptForLoop, SCRIPT_DEFS } from './scripts.js';
import { createMatch, applyDelivery, scorecard } from './engine.js';
import { httpError } from '../lib/http.js';

export const DEMO_ID = 'demo';

const positionOf = (b, loop) => ({
  loop, innings: b.innings, over: b.over, inningsComplete: !!b.inningsComplete, matchComplete: !!b.matchComplete,
});
const RECENT = 12;
const LATE_MS = 200; // log a tick that fires this much too late

export class MatchRunner extends EventEmitter {
  constructor({ matchId, auto, oversPerInnings = config.oversPerInnings, intervalMs = config.ballIntervalMs, keepLoops = config.keepLoops }) {
    super();
    this.matchId = matchId;
    this.auto = auto;
    this.overs = oversPerInnings;
    this.intervalMs = intervalMs;
    this.keepLoops = keepLoops;
    this.queue = Promise.resolve(); // serialises every write: no two balls can race
    this.timer = null;
    this.stopped = true;
    this.mayBowl = null; // set by lease.js: is this server allowed to bowl?
    this.recent = []; // last few ball records, newest last
    this.lockPosition = null; // {loop, innings, over} of the delivery being bowled right now
    this.oldestSeq = null;
    this.stats = { ticks: 0, maxGapMs: 0, lastTickAt: 0, errors: 0 };
  }

  get script() {
    return getScript(this.scriptId, this.overs);
  }

  /** Load position from MongoDB so seq, loop and score continue after a restart. */
  async init() {
    const [last] = await col.balls().find({ matchId: this.matchId }).sort({ seq: -1 }).limit(1).toArray();
    const doc = await col.matches().findOne({ _id: this.matchId });
    this.seq = Math.max(last?.seq || 0, doc?.seq || 0);
    if (last) {
      this.loop = last.loop;
      this.scriptId = last.scriptId;
      this.idx = last.idx + 1;
    } else {
      this.loop = (doc?.loop || 0) + 1;
      this.scriptId = this.pickScript(this.loop);
      this.idx = 0;
    }
    this.rebuildState();
    this.recent = (await col.balls().find({ matchId: this.matchId }, { projection: { _id: 0 } }).sort({ seq: -1 }).limit(RECENT).toArray()).reverse();
    this.lastBall = this.recent.at(-1) || null;
    this.lockPosition = this.lastBall ? positionOf(this.lastBall, this.lastBall.loop) : null;
    await this.refreshOldestSeq();
    await col.matches().updateOne(
      { _id: this.matchId },
      { $setOnInsert: { createdAt: new Date(), kind: this.auto ? 'demo' : 'sandbox' }, $set: { seq: this.seq, loop: this.loop, scriptId: this.scriptId, idx: this.idx } },
      { upsert: true },
    );
    return this;
  }

  pickScript(loop) {
    if (this.matchId === DEMO_ID) return scriptForLoop(loop);
    // sandbox: stable script from the id
    let h = 0;
    for (const c of this.matchId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return SCRIPT_DEFS[(h + loop) % SCRIPT_DEFS.length].id;
  }

  /** Replays the current script up to idx to get the live scoreboard (pure + deterministic). */
  rebuildState() {
    const s = this.script;
    this.state = createMatch(s.config);
    for (let i = 0; i < this.idx && i < s.outcomes.length; i++) applyDelivery(this.state, s.outcomes[i]);
  }

  async refreshOldestSeq() {
    const [first] = await col.balls().find({ matchId: this.matchId }, { projection: { seq: 1 } }).sort({ seq: 1 }).limit(1).toArray();
    this.oldestSeq = first?.seq ?? null;
  }

  start() {
    if (!this.auto || !this.stopped) return;
    this.stopped = false;
    const now = Date.now();
    // Keep the rhythm of the last ball (perhaps bowled by another server); if it is overdue, bowl now.
    const due = (this.lastBall?.ts ?? now) + this.intervalMs;
    this.nextAt = Math.min(Math.max(due, now), now + this.intervalMs);
    this.stats.lastTickAt = 0;
    this.schedule();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  schedule() {
    if (this.stopped) return;
    const now = Date.now();
    // Drift correction: aim at a fixed timeline (start + n * interval).
    // If we fell behind (slow DB, sleeping laptop) fire now and restart the timeline.
    if (this.nextAt < now) this.nextAt = now;
    this.timer = setTimeout(() => this.tick(), this.nextAt - now);
  }

  async tick() {
    const startedAt = Date.now();
    const cpu = process.cpuUsage(this.cpuAtLastTick);
    this.cpuAtLastTick = process.cpuUsage();
    const lateMs = startedAt - this.nextAt;
    // Little CPU used by us + a late timer = the machine did not give us CPU time.
    if (lateMs > LATE_MS) console.warn(`[simulator] timer fired ${lateMs} ms late (we used ${Math.round((cpu.user + cpu.system) / 1000)} ms of CPU since the last ball)`);
    if (this.stats.lastTickAt) this.stats.maxGapMs = Math.max(this.stats.maxGapMs, startedAt - this.stats.lastTickAt);
    this.stats.lastTickAt = startedAt;
    this.stats.ticks++;
    this.nextAt += this.intervalMs;
    this.schedule(); // schedule the next tick first, so a slow save cannot delay it
    try {
      await this.step();
    } catch (e) {
      if (e.code === 'not_leader') return; // another server bowls now; lease.js stops this timer
      this.stats.errors++;
      console.error('[simulator] tick failed, will retry same ball next tick:', e.message);
    }
  }

  /** Bowl `n` balls through the single write queue. Used by the timer and by /simulate. */
  step(n = 1) {
    const run = async () => {
      if (this.mayBowl && !(await this.mayBowl())) throw httpError(503, 'not_leader', 'The server is being replaced, try again in a minute');
      const out = [];
      for (let i = 0; i < n; i++) out.push(await this.bowlOne());
      return out;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async bowlOne() {
    if (this.idx >= this.script.balls.length) this.startNewLoop();
    const scripted = this.script.balls[this.idx];
    const ts = Date.now();
    // Lock predictions for this over NOW (server time), before the async save.
    this.lockPosition = positionOf(scripted, this.loop);

    const ball = {
      type: 'ball',
      matchId: this.matchId,
      seq: this.seq + 1,
      loop: this.loop,
      scriptId: this.scriptId,
      idx: this.idx,
      ...scripted,
      ts,
    };
    // 1) save
    try {
      await col.balls().insertOne({ ...ball });
    } catch (e) {
      if (e?.code === 11000) {
        // another server already saved this seq (the lease should prevent it): take its ball instead
        await this.readNewBalls();
        throw new Error('seq conflict, resynced', { cause: e });
      }
      throw e;
    }
    // 2) advance in-memory position only after the save succeeded
    this.seq = ball.seq;
    this.idx += 1;
    applyDelivery(this.state, this.script.outcomes[ball.idx]);
    this.lastBall = ball;
    this.recent.push(ball);
    if (this.recent.length > RECENT) this.recent.shift();
    if (this.oldestSeq == null) this.oldestSeq = ball.seq;
    col.matches()
      .updateOne({ _id: this.matchId }, { $set: { seq: this.seq, loop: this.loop, scriptId: this.scriptId, idx: this.idx, updatedAt: new Date() } })
      .catch((e) => console.error('[simulator] match doc update failed', e.message));
    // 3) broadcast + side effects (listeners must not throw / block)
    this.emit('ball', ball, this);
    return ball;
  }

  /** Takes over balls that another server saved, in order, and passes them on to our own fans. */
  catchUp() {
    const p = this.queue.then(() => this.readNewBalls());
    this.queue = p.catch(() => {});
    return p;
  }

  async readNewBalls() {
    const loop = this.loop;
    const balls = await col.balls().find({ matchId: this.matchId, seq: { $gt: this.seq } }, { projection: { _id: 0 } }).sort({ seq: 1 }).toArray();
    for (const ball of balls) {
      this.applyRemote(ball);
      this.emit('remoteBall', ball, this);
    }
    if (this.loop !== loop || this.oldestSeq == null) await this.refreshOldestSeq();
  }

  /**
   * Another server bowled this ball (lease.js or Redis scale-out): apply a ball it already saved,
   * so snapshot, seq and the prediction lock are right here too. No side effects.
   */
  applyRemote(ball) {
    if (ball.seq <= this.seq) return;
    if (ball.loop !== this.loop || ball.scriptId !== this.scriptId || ball.idx !== this.idx) {
      this.loop = ball.loop;
      this.scriptId = ball.scriptId;
      this.idx = ball.idx;
      this.rebuildState();
    }
    applyDelivery(this.state, this.script.outcomes[ball.idx]);
    this.idx = ball.idx + 1;
    this.seq = ball.seq;
    this.lastBall = ball;
    this.lockPosition = positionOf(ball, ball.loop);
    this.recent.push(ball);
    if (this.recent.length > RECENT) this.recent.shift();
  }

  startNewLoop() {
    this.loop += 1;
    this.scriptId = this.pickScript(this.loop);
    this.idx = 0;
    this.state = createMatch(this.script.config);
    this.emit('loop', this.loop, this);
    // Keep only recent loops so free storage never fills. Fire and forget.
    const cutoff = this.loop - this.keepLoops;
    if (cutoff >= 1) {
      col.balls()
        .deleteMany({ matchId: this.matchId, loop: { $lte: cutoff } })
        .then(() => this.refreshOldestSeq())
        .catch((e) => console.error('[simulator] prune failed', e.message));
    }
  }

  /** What the match list / match page shows. */
  snapshot() {
    const card = scorecard(this.state);
    const s = this.script;
    return {
      id: this.matchId,
      kind: this.auto ? 'demo' : 'sandbox',
      title: `${s.config.teams[0].name} vs ${s.config.teams[1].name}`,
      scriptTitle: s.title,
      status: 'live',
      teams: s.config.teams.map((t) => ({ name: t.name, short: t.short, players: t.players })),
      oversPerInnings: this.overs,
      loop: this.loop,
      seq: this.seq,
      oldestSeq: this.oldestSeq,
      ballIntervalMs: this.intervalMs,
      lastSix: this.recent.slice(-6),
      scorecard: card,
      serverTime: Date.now(),
    };
  }
}
