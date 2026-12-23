// Keeps one MatchRunner per match id in memory.
import { col } from '../db.js';
import { config } from '../config.js';
import { MatchRunner, DEMO_ID } from './simulator.js';

const SANDBOX_ID = /^[a-z0-9][a-z0-9-]{2,31}$/;
const MAX_SANDBOXES = 10;
const SANDBOX_TTL_MS = 24 * 3600 * 1000;

export class Registry {
  constructor() {
    this.runners = new Map();
    this.listeners = [];
  }

  /** Every runner (existing and future) gets these 'ball' / 'loop' listeners. */
  onRunner(fn) {
    this.listeners.push(fn);
    for (const r of this.runners.values()) fn(r);
  }

  async add(runner) {
    await runner.init();
    this.runners.set(runner.matchId, runner);
    for (const fn of this.listeners) fn(runner);
    return runner;
  }

  async startDemo({ autoStart = true } = {}) {
    const r = await this.add(new MatchRunner({ matchId: DEMO_ID, auto: true }));
    if (config.simulatorEnabled && autoStart) r.start();
    // restore sandbox matches created before a restart
    const sandboxes = await col.matches().find({ kind: 'sandbox' }).toArray();
    for (const m of sandboxes) {
      if (Date.now() - new Date(m.createdAt).getTime() > SANDBOX_TTL_MS) await this.deleteSandbox(m._id);
      else await this.add(new MatchRunner({ matchId: m._id, auto: false }));
    }
    return r;
  }

  get(id) {
    return this.runners.get(id) || null;
  }

  list() {
    return [...this.runners.values()];
  }

  async getOrCreateSandbox(id) {
    const existing = this.get(id);
    if (existing) return existing;
    if (!SANDBOX_ID.test(id)) return null;
    const count = this.list().filter((r) => !r.auto).length;
    if (count >= MAX_SANDBOXES) {
      // drop the oldest sandbox to make room
      const oldest = await col.matches().find({ kind: 'sandbox' }).sort({ createdAt: 1 }).limit(1).toArray();
      if (oldest[0]) await this.deleteSandbox(oldest[0]._id);
    }
    return this.add(new MatchRunner({ matchId: id, auto: false }));
  }

  async deleteSandbox(id) {
    if (id === DEMO_ID) return;
    this.runners.get(id)?.stop();
    this.runners.delete(id);
    await Promise.all([
      col.matches().deleteOne({ _id: id }),
      col.balls().deleteMany({ matchId: id }),
      col.predictions().deleteMany({ matchId: id }),
      col.chat().deleteMany({ matchId: id }),
    ]);
  }

  stopAll() {
    for (const r of this.runners.values()) r.stop();
  }
}
