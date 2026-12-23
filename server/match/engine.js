// Pure cricket scoring engine. No I/O, no randomness.
// Same code is used by: the script generator, the live simulator,
// "Ask the match" (rebuilt from MongoDB balls) and the unit tests.
//
// An "outcome" describes what happened on one delivery:
//   { extraType: null|'wide'|'noball'|'bye'|'legbye',
//     batRuns: 0-6, extraRuns: number,
//     wicket: null | { kind, out: 'striker'|'nonStriker', fielder? } }
// Rules used (simplified T20 laws):
//   - wide: extraRuns >= 1 (1 penalty + runs run). Not a legal ball, batter faces nothing.
//   - noball: extraRuns >= 1 (1 penalty + byes run). Not legal. Batter gets batRuns.
//   - bye / legbye: legal, runs go to extras, not to the bowler.
//   - Overs count legal balls only.
//   - Odd runs actually run => batters cross. End of over => strike swaps.

export const WICKET_KINDS = ['bowled', 'caught', 'lbw', 'run out', 'stumped'];
const BOWLER_CREDITED = new Set(['bowled', 'caught', 'lbw', 'stumped']);

export function oversLabel(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

function newInnings(number, batting, bowling, bowlerRotation, target) {
  return {
    number,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wide: 0, noball: 0, bye: 0, legbye: 0 },
    batters: batting.players.map((name) => ({
      name, runs: 0, balls: 0, fours: 0, sixes: 0, batted: false, out: false, howOut: '',
    })),
    bowlers: {},
    bowlerRotation, // names, bowler for over k (0-based) = rotation[k % len]
    striker: 0,
    nonStriker: 1,
    nextBatter: 2,
    overRuns: [], // runs (incl. extras) per over, index = over - 1
    partnership: { runs: 0, balls: 0, batters: [batting.players[0], batting.players[1]] },
    partnerships: [],
    fallOfWickets: [],
    target: target ?? null,
    complete: false,
    endReason: null,
  };
}

/**
 * config = { oversPerInnings, teams: [teamA, teamB] } where team =
 *   { name, short, players: [11 names], bowlers: [names], rotation: [names] }
 * teams[0] bats first.
 */
export function createMatch(config) {
  const [a, b] = config.teams;
  const state = {
    oversPerInnings: config.oversPerInnings,
    teams: config.teams,
    innings: [newInnings(1, a, b, b.rotation || b.bowlers)],
    current: 0,
    complete: false,
    result: null,
    winner: null,
  };
  state.innings[0].batters[0].batted = true;
  state.innings[0].batters[1].batted = true;
  return state;
}

export function currentInnings(state) {
  return state.innings[state.current];
}

function bowlerFor(inn, overIndex) {
  const rot = inn.bowlerRotation;
  return rot[overIndex % rot.length];
}

function validateOutcome(o) {
  const extraType = o.extraType ?? null;
  if (![null, 'wide', 'noball', 'bye', 'legbye'].includes(extraType)) throw new Error('bad extraType');
  const batRuns = o.batRuns ?? 0;
  const extraRuns = o.extraRuns ?? 0;
  if (!Number.isInteger(batRuns) || batRuns < 0 || batRuns > 6) throw new Error('bad batRuns');
  if (!Number.isInteger(extraRuns) || extraRuns < 0 || extraRuns > 7) throw new Error('bad extraRuns');
  if ((extraType === 'wide' || extraType === 'noball') && extraRuns < 1) throw new Error('penalty missing');
  if ((extraType === 'wide' || extraType === 'bye' || extraType === 'legbye') && batRuns) throw new Error('no bat runs on this extra');
  if (!extraType && extraRuns) throw new Error('extraRuns without extraType');
  const w = o.wicket || null;
  if (w) {
    if (!WICKET_KINDS.includes(w.kind)) throw new Error('bad wicket kind');
    if (extraType === 'noball' && w.kind !== 'run out') throw new Error('only run out on a no-ball');
    if (extraType === 'wide' && !['run out', 'stumped'].includes(w.kind)) throw new Error('bad wicket on wide');
    if (w.kind !== 'run out' && w.out === 'nonStriker') throw new Error('only run out can dismiss non-striker');
  }
  return { extraType, batRuns, extraRuns, wicket: w };
}

/**
 * Apply one delivery. Mutates `state` and returns a ball record (plain data,
 * safe to store). Throws if the match is complete or the outcome is invalid.
 */
export function applyDelivery(state, rawOutcome) {
  if (state.complete) throw new Error('match complete');
  const o = validateOutcome(rawOutcome);
  const inn = currentInnings(state);
  const overIndex = Math.floor(inn.legalBalls / 6);
  const over = overIndex + 1;
  const bowler = bowlerFor(inn, overIndex);
  const strikerName = inn.batters[inn.striker].name;
  const nonStrikerName = inn.batters[inn.nonStriker].name;

  const legal = o.extraType !== 'wide' && o.extraType !== 'noball';
  const totalRuns = o.batRuns + o.extraRuns;

  // runs physically run between the wickets (decides crossing)
  let runsRun = o.batRuns;
  if (o.extraType === 'bye' || o.extraType === 'legbye') runsRun = o.extraRuns;
  if (o.extraType === 'wide') runsRun = o.extraRuns - 1;
  if (o.extraType === 'noball') runsRun = o.batRuns + (o.extraRuns - 1);
  if (o.batRuns === 4 || o.batRuns === 6) runsRun = 0; // boundary: no crossing

  // --- team totals
  inn.runs += totalRuns;
  if (o.extraType) inn.extras[o.extraType] += o.extraRuns;
  if (legal) inn.legalBalls += 1;
  inn.overRuns[overIndex] = (inn.overRuns[overIndex] || 0) + totalRuns;

  // --- batter
  const bat = inn.batters[inn.striker];
  if (o.extraType !== 'wide') bat.balls += 1;
  bat.runs += o.batRuns;
  if (o.batRuns === 4) bat.fours += 1;
  if (o.batRuns === 6) bat.sixes += 1;

  // --- bowler
  const bw = (inn.bowlers[bowler] ||= { name: bowler, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noballs: 0 });
  if (legal) bw.legalBalls += 1;
  bw.runs += o.batRuns + (o.extraType === 'wide' || o.extraType === 'noball' ? o.extraRuns : 0);
  if (o.extraType === 'wide') bw.wides += 1;
  if (o.extraType === 'noball') bw.noballs += 1;

  // --- partnership
  inn.partnership.runs += totalRuns;
  if (legal) inn.partnership.balls += 1;

  // --- crossing
  if (runsRun % 2 === 1) [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];

  // --- wicket
  let wicket = null;
  if (o.wicket) {
    const outName = o.wicket.out === 'nonStriker' ? nonStrikerName : strikerName;
    const outIdx = inn.batters.findIndex((b) => b.name === outName);
    const outBat = inn.batters[outIdx];
    outBat.out = true;
    const kind = o.wicket.kind;
    const fielder = o.wicket.fielder || null;
    outBat.howOut =
      kind === 'bowled' ? `b ${bowler}` :
      kind === 'lbw' ? `lbw b ${bowler}` :
      kind === 'caught' ? `c ${fielder || 'sub'} b ${bowler}` :
      kind === 'stumped' ? `st ${fielder || 'keeper'} b ${bowler}` :
      `run out (${fielder || 'direct hit'})`;
    if (BOWLER_CREDITED.has(kind)) bw.wickets += 1;
    inn.wickets += 1;
    inn.fallOfWickets.push({ wicket: inn.wickets, runs: inn.runs, overs: oversLabel(inn.legalBalls), batter: outName });
    inn.partnerships.push({ ...inn.partnership, wicket: inn.wickets });
    wicket = { kind, playerOut: outName, fielder, creditedTo: BOWLER_CREDITED.has(kind) ? bowler : null };

    const slot = outIdx === inn.striker ? 'striker' : 'nonStriker';
    if (inn.nextBatter < inn.batters.length && inn.wickets < 10) {
      const incoming = inn.nextBatter++;
      inn.batters[incoming].batted = true;
      if (slot === 'striker') inn.striker = incoming; else inn.nonStriker = incoming;
      inn.partnership = { runs: 0, balls: 0, batters: [inn.batters[inn.striker].name, inn.batters[inn.nonStriker].name] };
    }
  }

  // --- innings / match end
  const allOut = inn.wickets >= 10;
  const oversDone = inn.legalBalls >= state.oversPerInnings * 6;
  const chased = inn.target != null && inn.runs >= inn.target;
  const overComplete = legal && inn.legalBalls % 6 === 0;
  if (allOut || oversDone || chased) {
    inn.complete = true;
    inn.endReason = chased ? 'target reached' : allOut ? 'all out' : 'overs complete';
    if (!wicket || !allOut) inn.partnerships.push({ ...inn.partnership, wicket: null, unbroken: true });
  } else if (overComplete) {
    [inn.striker, inn.nonStriker] = [inn.nonStriker, inn.striker];
  }

  const ballInOver = legal ? ((inn.legalBalls - 1) % 6) + 1 : inn.legalBalls % 6;
  const ball = {
    innings: inn.number,
    over,
    ballInOver, // legal balls bowled in this over after this delivery
    label: `${overIndex}.${legal ? ballInOver : inn.legalBalls % 6}`,
    legal,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    batter: strikerName,
    nonStriker: nonStrikerName,
    bowler,
    extraType: o.extraType,
    batRuns: o.batRuns,
    extraRuns: o.extraRuns,
    runs: totalRuns,
    wicket,
    event: eventName(o, wicket),
    overComplete: overComplete || inn.complete,
    inningsComplete: inn.complete,
    score: {
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: oversLabel(inn.legalBalls),
      runRate: runRate(inn.runs, inn.legalBalls),
      target: inn.target,
    },
  };
  if (inn.target != null && !inn.complete) {
    const need = inn.target - inn.runs;
    const ballsLeft = state.oversPerInnings * 6 - inn.legalBalls;
    ball.score.need = need;
    ball.score.ballsLeft = ballsLeft;
    ball.score.requiredRate = runRate(need, ballsLeft);
  }

  if (inn.complete) {
    if (state.current === 0) {
      const [a, b] = state.teams;
      const second = newInnings(2, b, a, a.rotation || a.bowlers, inn.runs + 1);
      second.batters[0].batted = true;
      second.batters[1].batted = true;
      state.innings.push(second);
      state.current = 1;
    } else {
      finishMatch(state);
      ball.matchComplete = true;
      ball.result = state.result;
    }
  }
  return ball;
}

function finishMatch(state) {
  const [i1, i2] = state.innings;
  state.complete = true;
  if (i2.runs >= i2.target) {
    state.winner = i2.battingTeam;
    const w = 10 - i2.wickets;
    state.result = `${i2.battingTeam} won by ${w} wicket${w === 1 ? '' : 's'}`;
  } else if (i2.runs === i1.runs) {
    state.winner = null;
    state.result = 'Match tied';
  } else {
    state.winner = i1.battingTeam;
    const r = i1.runs - i2.runs;
    state.result = `${i1.battingTeam} won by ${r} run${r === 1 ? '' : 's'}`;
  }
}

function eventName(o, wicket) {
  if (wicket) return 'wicket';
  if (o.batRuns === 6) return 'six';
  if (o.batRuns === 4) return 'four';
  if (o.extraType) return o.extraType;
  return o.batRuns === 0 ? 'dot' : 'runs';
}

/** Extract the replayable outcome from a stored ball record. */
export function outcomeOf(ball) {
  let wicket = null;
  if (ball.wicket) {
    wicket = {
      kind: ball.wicket.kind,
      out: ball.wicket.playerOut === ball.nonStriker && ball.wicket.playerOut !== ball.batter ? 'nonStriker' : 'striker',
      fielder: ball.wicket.fielder,
    };
  }
  return { extraType: ball.extraType, batRuns: ball.batRuns, extraRuns: ball.extraRuns, wicket };
}

/** Rebuild full match state from stored balls of one loop (in seq order). */
export function rebuild(config, balls) {
  const state = createMatch(config);
  for (const b of balls) applyDelivery(state, outcomeOf(b));
  return state;
}

/** Compact scorecard for APIs and the UI. */
export function scorecard(state) {
  return {
    complete: state.complete,
    result: state.result,
    current: state.current + 1,
    innings: state.innings.map((inn) => ({
      number: inn.number,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: oversLabel(inn.legalBalls),
      legalBalls: inn.legalBalls,
      runRate: runRate(inn.runs, inn.legalBalls),
      target: inn.target,
      extras: { ...inn.extras, total: Object.values(inn.extras).reduce((s, x) => s + x, 0) },
      complete: inn.complete,
      endReason: inn.endReason,
      batting: inn.batters
        .filter((b) => b.batted)
        .map((b, i) => ({
          name: b.name, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes,
          strikeRate: b.balls ? Math.round((b.runs / b.balls) * 10000) / 100 : 0,
          out: b.out, howOut: b.out ? b.howOut : 'not out',
          onStrike: !inn.complete && !b.out && inn.batters[inn.striker].name === b.name,
          order: i + 1,
        })),
      bowling: Object.values(inn.bowlers).map((b) => ({
        name: b.name, overs: oversLabel(b.legalBalls), legalBalls: b.legalBalls, runs: b.runs,
        wickets: b.wickets, wides: b.wides, noballs: b.noballs,
        economy: runRate(b.runs, b.legalBalls),
      })),
      fallOfWickets: inn.fallOfWickets,
      partnerships: inn.partnerships.concat(inn.complete ? [] : [{ ...inn.partnership, current: true }]),
      overRuns: inn.overRuns,
    })),
  };
}
