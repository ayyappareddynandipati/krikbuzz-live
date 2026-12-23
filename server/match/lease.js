// Only one server may run the demo match at a time.
//
// During a Render deploy the old and the new server both run for about a minute. A small
// document in MongoDB says who bowls and until when:  { _id: 'simulator', owner, expiresAt }.
//  - The leader renews it every second; it lasts 3 seconds.
//  - The other server tries to take it every 250 ms, and meanwhile passes the leader's balls on
//    to its own fans, so they never see a frozen match.
//  - Normal shutdown: the leader deletes it, so the next server continues at once.
//  - Crash: nobody renews it, so it runs out and the next server takes it.
// If this ever went wrong, the unique index on { matchId, seq } still stops a double ball.
import { randomUUID } from 'node:crypto';
import { col } from '../db.js';

const ID = 'simulator';

export function createSimulatorLease({ runner, onLead, ttlMs = 3000, renewMs = 1000, pollMs = 250 }) {
  const owner = randomUUID(); // not the process id: two containers can have the same one
  let heldUntil = 0; // by our own clock
  let leading = false;
  let stopped = false;
  let timer = null;
  let beating = Promise.resolve();
  let lastError = '';

  /** Takes or renews the lease in one atomic step, using the database's clock ($$NOW). */
  async function claim() {
    const askedAt = Date.now();
    const free = { $or: [{ $eq: ['$owner', owner] }, { $lte: ['$expiresAt', '$$NOW'] }] }; // no document yet counts as free
    let doc = null;
    try {
      doc = await col.leases().findOneAndUpdate(
        { _id: ID },
        [{ $set: {
          owner: { $cond: [free, owner, '$owner'] },
          expiresAt: { $cond: [free, { $add: ['$$NOW', ttlMs] }, '$expiresAt'] },
        } }],
        { upsert: true, returnDocument: 'after' },
      );
    } catch (e) {
      if (e?.code !== 11000) throw e; // 11000: the other server created it a moment earlier
    }
    const held = doc?.owner === owner;
    heldUntil = held ? askedAt + ttlMs : 0;
    return held;
  }

  /** Asked by the runner before every ball. Goes to the database only if our lease ran out. */
  async function mayBowl() {
    return !stopped && (heldUntil > Date.now() || (await claim()));
  }

  async function beat() {
    try {
      const held = await claim();
      if (held && !leading) {
        await runner.catchUp(); // balls the old leader saved last
        if (stopped) return;
        leading = true;
        const ago = runner.lastBall ? `, last ball ${Date.now() - runner.lastBall.ts} ms ago` : '';
        console.log(`[simulator] this server now runs the demo match${ago}`);
        runner.start();
        onLead?.();
      } else if (!held) {
        if (leading) {
          leading = false;
          runner.stop();
          console.log('[simulator] another server runs the demo match now');
        }
        await runner.catchUp();
      }
      lastError = '';
    } catch (e) {
      if (e.message !== lastError) console.error('[simulator] lease check failed, will retry:', e.message);
      lastError = e.message;
    } finally {
      if (!stopped) timer = setTimeout(() => { beating = beat(); }, leading ? renewMs : pollMs);
    }
  }

  return {
    mayBowl,
    isLeader: () => leading,
    start() {
      runner.mayBowl = mayBowl;
      beating = beat();
      return beating;
    },
    /** Shutdown: finish the ball in progress, then let the next server continue. */
    async release() {
      stopped = true;
      clearTimeout(timer);
      runner.stop();
      await beating;
      await runner.queue;
      leading = false;
      await col.leases().deleteOne({ _id: ID, owner }).catch((e) => console.error('[simulator] lease release failed', e.message));
    },
  };
}
