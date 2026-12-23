// Pure match state for the page: { match, balls }. No React and no network, so it is unit tested.
//
// Each WebSocket ball updates the score, the last balls AND the full scorecard in one step.
// The scorecard maths is the server's own engine (server/match/engine.js), not a copy:
// we turn the scorecard we have back into engine state, bowl the ball, and read the new card.
import { createMatch, applyDelivery, outcomeOf, scorecard } from '../../../server/match/engine.js';

const MAX_BALLS = 80;

/** Scorecard JSON -> engine state, ready to receive `ball`. */
function engineState(match, ball) {
  const card = structuredClone(match.scorecard); // the engine changes its state in place
  const innings = card.innings.map((inn) => {
    const rows = new Map(inn.batting.map((b) => [b.name, b]));
    const squad = match.teams.find((t) => t.name === inn.battingTeam).players;
    const { current: _current, ...partnership } = inn.partnerships.find((p) => p.current) || { runs: 0, balls: 0 };
    const names = [...new Set([...rows.keys(), ...squad])]; // batters come in squad order
    return {
      ...inn,
      extras: { wide: inn.extras.wide, noball: inn.extras.noball, bye: inn.extras.bye, legbye: inn.extras.legbye },
      batters: names.map((name) => rows.has(name)
        ? { ...rows.get(name), batted: true }
        : { name, runs: 0, balls: 0, fours: 0, sixes: 0, batted: false, out: false, howOut: '' }),
      bowlers: Object.fromEntries(inn.bowling.map((b) => [b.name, b])),
      striker: 0,
      nonStriker: 1,
      nextBatter: rows.size,
      partnership,
      partnerships: inn.partnerships.filter((p) => !p.current),
    };
  });

  // the ball itself says who bowls and who is at each end
  const now = innings[card.current - 1];
  now.bowlerRotation = [ball.bowler];
  const indexOf = (name) => {
    let i = now.batters.findIndex((b) => b.name === name);
    if (i < 0) i = now.batters.push({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: '' }) - 1; // squad not known yet
    if (!now.batters[i].batted) {
      now.batters[i].batted = true;
      now.nextBatter = i + 1;
    }
    return i;
  };
  now.striker = indexOf(ball.batter);
  now.nonStriker = indexOf(ball.nonStriker);

  return { oversPerInnings: match.oversPerInnings, teams: match.teams, innings, current: card.current - 1, complete: card.complete, result: card.result };
}

/** First ball of a new match: start a card from the ball. `partial` = squads still to be fetched. */
function newMatch(old, ball) {
  const teams = [{ name: ball.battingTeam, players: [ball.batter, ball.nonStriker] }, { name: ball.bowlingTeam, players: [] }];
  return {
    ...old, loop: ball.loop, seq: ball.seq - 1, teams, partial: true, openPrediction: null,
    title: `${ball.battingTeam} vs ${ball.bowlingTeam}`,
    scorecard: scorecard(createMatch({ oversPerInnings: old.oversPerInnings, teams })),
  };
}

function nextMatch(match, ball) {
  if (!match || ball.seq <= match.seq) return match; // already counted
  let base = match;
  if (ball.loop !== match.loop && ball.idx === 0) base = newMatch(match, ball);
  // a missing ball, or an innings break before we know the other squad: keep the card and refetch
  if (ball.loop !== base.loop || ball.seq !== base.seq + 1 || (base.partial && ball.inningsComplete)) return { ...match, partial: true };
  const state = engineState(base, ball);
  applyDelivery(state, outcomeOf(ball));
  return { ...base, seq: ball.seq, scorecard: scorecard(state) };
}

/** A ball from the WebSocket. */
export function applyBall(state, ball) {
  const last = state.balls.at(-1);
  if (last && ball.seq <= last.seq) return state; // duplicate
  return { match: nextMatch(state.match, ball), balls: [...state.balls, ball].slice(-MAX_BALLS) };
}

/** A full match from GET /api/matches/:id. It may be older or newer than the balls we already have. */
export function applySnapshot(state, snap) {
  const bySeq = new Map([...snap.lastSix, ...state.balls].map((b) => [b.seq, b]));
  const balls = [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_BALLS);
  return { match: balls.reduce(nextMatch, snap), balls };
}

/** Does this ball mean we should fetch the full match again? */
export function shouldRefetch(state, ball) {
  return !!state.match?.partial || (!!ball.inningsComplete && !ball.matchComplete);
}
