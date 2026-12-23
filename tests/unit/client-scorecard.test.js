// The browser updates its scorecard from each WebSocket ball. After EVERY ball it must equal
// the scorecard the server would send. The server card is built from the script's outcomes;
// the client only sees JSON: one snapshot, then ball messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, applyDelivery, scorecard } from '../../server/match/engine.js';
import { allScripts } from '../../server/match/scripts.js';
import { applyBall, applySnapshot, shouldRefetch } from '../../client/src/lib/matchState.js';

const json = (x) => JSON.parse(JSON.stringify(x)); // what really crosses the network
const EMPTY = { match: null, balls: [] };

/** A pretend server: bowls outcomes and gives the same snapshot fields as MatchRunner.snapshot(). */
function server(config, { loop = 1, seq = 0 } = {}) {
  const state = createMatch(config);
  let idx = 0;
  const recent = [];
  return {
    bowl(outcome) {
      const ball = json({ type: 'ball', matchId: 'demo', seq: ++seq, loop, idx: idx++, ...applyDelivery(state, outcome) });
      recent.push(ball);
      return ball;
    },
    card: () => json(scorecard(state)),
    snapshot: () => json({
      id: 'demo', loop, seq, oversPerInnings: config.oversPerInnings, lastSix: recent.slice(-6), scorecard: scorecard(state),
      teams: config.teams.map((t) => ({ name: t.name, short: t.short, players: t.players })),
    }),
  };
}

test('client scorecard equals the server scorecard after every ball of all 5 scripts (1,112 balls)', () => {
  let balls = 0;
  const seen = new Set();
  for (const s of allScripts(20)) {
    const srv = server(s.config);
    let client = applySnapshot(EMPTY, srv.snapshot()); // one fetch, before the first ball
    for (const o of s.outcomes) {
      const ball = srv.bowl(o);
      client = applyBall(client, ball);
      assert.deepEqual(client.match.scorecard, srv.card(), `${s.id} seq ${ball.seq} (${ball.event})`);
      assert.equal(client.match.seq, client.balls.at(-1).seq, 'scoreboard and scorecard show the same ball');
      seen.add(ball.event);
      if (ball.inningsComplete) seen.add(`innings ${ball.innings} over`);
      balls++;
    }
  }
  assert.equal(balls, 1112);
  for (const k of ['wide', 'noball', 'bye', 'legbye', 'wicket', 'innings 1 over', 'innings 2 over']) assert.ok(seen.has(k), `covers ${k}`);
});

test('a client that opens the page at any ball is right from the next ball on', () => {
  for (const s of allScripts(20)) {
    const srv = server(s.config);
    let snap = srv.snapshot();
    for (const o of s.outcomes) {
      const ball = srv.bowl(o);
      const client = applyBall(applySnapshot(EMPTY, snap), ball);
      assert.deepEqual(client.match.scorecard, srv.card(), `${s.id} joined before seq ${ball.seq}`);
      snap = srv.snapshot();
    }
  }
});

const team = (name, p) => ({ name, short: p, players: Array.from({ length: 11 }, (_, i) => `${p}${i + 1}`), bowlers: [`${p}7`, `${p}8`, `${p}9`] });
const o = (batRuns, extraType = null, extraRuns = 0, wicket = null) => ({ batRuns, extraType, extraRuns, wicket });
const runOut = (out) => ({ kind: 'run out', out, fielder: 'B2' });

test('rare balls the scripts do not contain also match (run outs on wides, no-balls and byes, all out)', () => {
  const srv = server({ oversPerInnings: 3, teams: [team('Alpha', 'A'), team('Beta', 'B')] });
  let client = applySnapshot(EMPTY, srv.snapshot());
  const outcomes = [
    o(0, 'wide', 2, runOut('nonStriker')), o(0, 'wide', 1, { kind: 'stumped', out: 'striker', fielder: 'B6' }), o(1, 'noball', 1, runOut('striker')),
    o(6, 'noball', 1), o(0, 'noball', 3), o(0, 'wide', 5), o(0, 'bye', 1, runOut('nonStriker')), o(0, 'legbye', 3), o(3), o(1, null, 0, runOut('striker')),
    o(1), o(0, null, 0, { kind: 'lbw', out: 'striker' }), // wicket on the last ball of the over
    ...Array.from({ length: 4 }, () => o(0, null, 0, { kind: 'bowled', out: 'striker' })), // 10 down: all out
    o(4), o(6), o(6), o(6), // the chase
  ];
  for (const x of outcomes) {
    const ball = srv.bowl(x);
    client = applyBall(client, ball);
    assert.deepEqual(client.match.scorecard, srv.card(), `seq ${ball.seq}`);
  }
  assert.equal(client.match.scorecard.innings[0].endReason, 'all out');
});

test('a new match starts on its first ball, before the refetch gives the full squads', () => {
  const [a, b] = allScripts(20);
  const srv = server(a.config);
  let client = applySnapshot(EMPTY, srv.snapshot());
  for (const x of a.outcomes) client = applyBall(client, srv.bowl(x));
  const next = server(b.config, { loop: 2, seq: a.balls.length });
  for (const x of b.outcomes.slice(0, 40)) { // far longer than any refetch delay, wickets included
    client = applyBall(client, next.bowl(x));
    assert.deepEqual(client.match.scorecard.innings[0].runs, next.card().innings[0].runs);
    assert.deepEqual(client.match.scorecard.innings[0].wickets, next.card().innings[0].wickets);
    assert.equal(client.match.partial, true, 'keeps asking for the full match until it arrives');
  }
  client = applySnapshot(client, next.snapshot());
  assert.deepEqual(client.match.scorecard, next.card());
  assert.ok(!client.match.partial);
});

test('a slow snapshot never moves the score back, a newer one moves board and card together', () => {
  const s = allScripts(20)[0];
  const srv = server(s.config);
  let client = applySnapshot(EMPTY, srv.snapshot());
  for (const x of s.outcomes.slice(0, 10)) client = applyBall(client, srv.bowl(x));
  const old = srv.snapshot();
  for (const x of s.outcomes.slice(10, 13)) client = applyBall(client, srv.bowl(x));
  client = applySnapshot(client, old); // asked at ball 10, arrived at ball 13
  assert.equal(client.match.seq, 13);
  assert.deepEqual(client.match.scorecard, srv.card());

  const b14 = srv.bowl(s.outcomes[13]);
  client = applySnapshot(client, srv.snapshot()); // the snapshot beats the WebSocket message
  assert.equal(client.balls.at(-1).seq, 14);
  const after = applyBall(client, b14); // then the message arrives: nothing is counted twice
  assert.deepEqual(after.match.scorecard, srv.card());
  assert.deepEqual(after.balls.map((b) => b.seq), Array.from({ length: 14 }, (_, i) => i + 1));
});

test('full refetch only on an innings change, a match change or a hole in the balls', () => {
  const [a, b] = allScripts(20);
  const srv = server(a.config);
  let client = applySnapshot(EMPTY, srv.snapshot());
  const asked = [];
  const see = (ball) => {
    client = applyBall(client, ball);
    if (shouldRefetch(client, ball)) asked.push(ball.seq);
  };
  for (const x of a.outcomes) see(srv.bowl(x));
  assert.deepEqual(asked, [a.balls.findIndex((x) => x.inningsComplete) + 1], 'once in a whole match');
  const next = server(b.config, { loop: 2, seq: a.balls.length });
  see(next.bowl(b.outcomes[0]));
  assert.equal(asked.length, 2, 'match change');
  client = applySnapshot(client, next.snapshot());
  next.bowl(b.outcomes[1]); // this ball never reaches the client
  see(next.bowl(b.outcomes[2]));
  assert.equal(asked.length, 3, 'hole');
});
