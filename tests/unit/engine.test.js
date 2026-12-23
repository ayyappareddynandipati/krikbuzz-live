import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, applyDelivery, scorecard, rebuild, oversLabel, runRate } from '../../server/match/engine.js';
import { allScripts, getScript, SCRIPT_DEFS, scriptForLoop } from '../../server/match/scripts.js';

const team = (name, p) => ({
  name, short: name.slice(0, 3).toUpperCase(),
  players: Array.from({ length: 11 }, (_, i) => `${p}${i + 1}`),
  bowlers: [`${p}7`, `${p}8`, `${p}9`, `${p}10`, `${p}11`],
});
const cfg = (overs = 2) => ({ oversPerInnings: overs, teams: [team('Alpha', 'A'), team('Beta', 'B')] });
const dot = { extraType: null, batRuns: 0, extraRuns: 0 };
const run = (n) => ({ extraType: null, batRuns: n, extraRuns: 0 });

test('overs count legal balls only; wides and no-balls add runs, not balls', () => {
  const s = createMatch(cfg());
  applyDelivery(s, { extraType: 'wide', batRuns: 0, extraRuns: 1 });
  applyDelivery(s, { extraType: 'noball', batRuns: 4, extraRuns: 1 });
  const inn = s.innings[0];
  assert.equal(inn.legalBalls, 0);
  assert.equal(inn.runs, 6);
  assert.equal(inn.extras.wide, 1);
  assert.equal(inn.extras.noball, 1);
  assert.equal(inn.batters[0].runs, 4, 'no-ball bat runs go to the batter');
  assert.equal(inn.batters[0].balls, 1, 'no-ball counts as a ball faced, wide does not');
  assert.equal(inn.bowlers.B7?.runs ?? Object.values(inn.bowlers)[0].runs, 6, 'wide and no-ball runs go to the bowler');
  const b = applyDelivery(s, dot);
  assert.equal(b.score.overs, '0.1');
});

test('byes and leg-byes are legal, go to extras, not to the bowler', () => {
  const s = createMatch(cfg());
  applyDelivery(s, { extraType: 'bye', batRuns: 0, extraRuns: 4 });
  applyDelivery(s, { extraType: 'legbye', batRuns: 0, extraRuns: 1 });
  const inn = s.innings[0];
  assert.equal(inn.legalBalls, 2);
  assert.equal(inn.runs, 5);
  assert.equal(Object.values(inn.bowlers)[0].runs, 0);
  assert.equal(inn.batters[0].runs + inn.batters[1].runs, 0);
});

test('strike rotates on odd runs and at the end of the over', () => {
  const s = createMatch(cfg());
  const inn = s.innings[0];
  let b = applyDelivery(s, run(1));
  assert.equal(b.batter, 'A1');
  b = applyDelivery(s, run(2));
  assert.equal(b.batter, 'A2', 'A2 on strike after a single');
  for (let i = 0; i < 4; i++) b = applyDelivery(s, dot);
  assert.equal(b.overComplete, true);
  assert.equal(inn.batters[inn.striker].name, 'A1', 'end of over swaps strike');
  b = applyDelivery(s, dot);
  assert.notEqual(b.bowler, inn.bowlerRotation[0], 'new bowler each over');
  assert.equal(b.over, 2);
});

test('wicket brings in the next batter; run out can dismiss the non-striker', () => {
  const s = createMatch(cfg());
  let b = applyDelivery(s, { ...dot, wicket: { kind: 'bowled', out: 'striker' } });
  assert.equal(b.wicket.playerOut, 'A1');
  assert.equal(b.wicket.creditedTo, b.bowler);
  b = applyDelivery(s, dot);
  assert.equal(b.batter, 'A3');
  b = applyDelivery(s, { ...run(1), wicket: { kind: 'run out', out: 'nonStriker', fielder: 'B2' } });
  assert.equal(b.wicket.playerOut, 'A2');
  assert.equal(b.wicket.creditedTo, null, 'run out is not a bowler wicket');
  assert.equal(s.innings[0].wickets, 2);
  assert.equal(s.innings[0].runs, 1);
});

test('all out ends the innings and sets the target', () => {
  const s = createMatch(cfg(5));
  let b;
  for (let i = 0; i < 10; i++) b = applyDelivery(s, { ...dot, wicket: { kind: 'caught', out: 'striker', fielder: 'B1' } });
  assert.equal(b.inningsComplete, true);
  assert.equal(s.innings[0].endReason, 'all out');
  assert.equal(s.current, 1);
  assert.equal(s.innings[1].target, 1);
});

test('a chase ends as soon as the target is reached', () => {
  const s = createMatch(cfg(1));
  for (let i = 0; i < 6; i++) applyDelivery(s, run(2)); // 12 runs
  assert.equal(s.innings[1].target, 13);
  applyDelivery(s, run(6));
  const mid = applyDelivery(s, run(6));
  assert.equal(mid.inningsComplete, false, '12 of 13: not yet');
  assert.equal(mid.score.need, 1);
  const b = applyDelivery(s, run(1));
  assert.equal(b.inningsComplete, true);
  assert.equal(b.matchComplete, true);
  assert.equal(s.complete, true);
  assert.match(s.result, /Beta won by 10 wickets/);
  assert.throws(() => applyDelivery(s, dot), /match complete/);
});

test('invalid outcomes are rejected', () => {
  const s = createMatch(cfg());
  assert.throws(() => applyDelivery(s, { extraType: 'wide', batRuns: 0, extraRuns: 0 }));
  assert.throws(() => applyDelivery(s, { extraType: 'noball', batRuns: 0, extraRuns: 1, wicket: { kind: 'bowled', out: 'striker' } }));
  assert.throws(() => applyDelivery(s, { extraType: null, batRuns: 7, extraRuns: 0 }));
});

test('helpers: overs label and run rate', () => {
  assert.equal(oversLabel(0), '0.0');
  assert.equal(oversLabel(13), '2.1');
  assert.equal(runRate(0, 0), 0);
  assert.equal(runRate(45, 30), 9);
});

test('every script is internally consistent (totals add up)', () => {
  for (const s of allScripts()) {
    const state = rebuild(s.config, s.balls); // replay stored ball records
    const card = scorecard(state);
    assert.equal(card.complete, true, s.id);
    assert.equal(card.result, s.result);
    for (const inn of card.innings) {
      const bat = inn.batting.reduce((t, b) => t + b.runs, 0);
      assert.equal(bat + inn.extras.total, inn.runs, `${s.id} batting + extras = total`);
      const bowl = inn.bowling.reduce((t, b) => t + b.runs, 0);
      assert.equal(bowl + inn.extras.bye + inn.extras.legbye, inn.runs, `${s.id} bowling + byes = total`);
      const legal = inn.bowling.reduce((t, b) => t + b.legalBalls, 0);
      assert.equal(legal, inn.legalBalls);
      assert.ok(inn.legalBalls <= 120);
      for (const b of inn.bowling) assert.ok(b.legalBalls <= 24, 'max 4 overs per bowler');
      const overSum = inn.overRuns.reduce((t, x) => t + x, 0);
      assert.equal(overSum, inn.runs);
    }
  }
});

test('scripts are deterministic, varied, and at least 4', () => {
  assert.ok(SCRIPT_DEFS.length >= 4);
  const a = getScript('s1-run-fest');
  const results = new Set(allScripts().map((s) => s.result));
  assert.ok(results.size >= 4, 'different results');
  assert.equal(a.balls.length, getScript('s1-run-fest').balls.length);
  const kinds = new Set(allScripts().flatMap((s) => s.balls.map((b) => b.event)));
  for (const k of ['wide', 'noball', 'bye', 'legbye', 'wicket', 'four', 'six', 'dot']) assert.ok(kinds.has(k), `has ${k}`);
});

test('loop order is random-looking but never repeats a script back to back', () => {
  let prev = null;
  for (let loop = 1; loop <= 60; loop++) {
    const id = scriptForLoop(loop);
    assert.notEqual(id, prev, `loop ${loop}`);
    prev = id;
  }
});

test('the default ball interval leaves a safe margin under the 3 second rule', async () => {
  const { config } = await import('../../server/config.js');
  if (!process.env.BALL_INTERVAL_MS) assert.equal(config.ballIntervalMs, 2300);
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync('render.yaml', 'utf8'), /key: BALL_INTERVAL_MS\s+value: "2300"/);
});
