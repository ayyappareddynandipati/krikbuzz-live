// "Ask the match": every number is computed HERE, by code, from stored balls.
// The LLM never writes a number into an answer. Input: a validated intent.
import { scorecard, oversLabel, runRate } from '../match/engine.js';

export const INTENTS = [
  'score', 'top_scorer', 'best_bowler', 'run_rate', 'required_rate', 'last_over', 'over_runs',
  'partnership', 'player_stats', 'compare_players', 'extras', 'boundaries', 'fall_of_wickets',
  'dismissal', 'target', 'result', 'best_over', 'unsupported',
];

const REFUSE = {
  future: "I can't predict what hasn't happened yet. I only report what this match's recorded balls show.",
  other_match: 'I only have data for this match, not other matches, seasons or career records.',
  unknown_player: "That player isn't in this match, so I have no data on them.",
  no_data: "I can't answer that type of question yet, so I won't guess. Try asking about the score, top scorer or best bowler.",
  not_supported: "I can tell you the top scorer and best bowler, but not the lowest or worst ones yet.",
  not_started: 'No balls have been bowled in this innings yet.',
  off_topic: 'I can only answer questions about this match from its recorded balls.',
};

export function refusal(reason) {
  return { answer: REFUSE[reason] || REFUSE.no_data, refused: true, reason };
}

/** "1 run", "2 runs" */
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fmtBat = (b) => `${b.name} ${b.runs}${b.out ? '' : '*'} (${count(b.balls, 'ball')}, ${b.fours}x4, ${b.sixes}x6)`;
const fmtBowl = (b) => `${b.name} ${b.wickets}/${b.runs} in ${b.overs} overs (economy ${b.economy})`;

function pickInnings(card, n) {
  if (n === 1 || n === 2) return card.innings[n - 1] || null;
  return card.innings[card.current - 1];
}

/** Context = { state (engine), balls (stored, this loop), asOf } */
export function answerIntent(intent, ctx) {
  const { state, balls } = ctx;
  const card = scorecard(state);
  const p = intent.params || {};
  const asOf = balls.length ? ` (as of ball ${balls.at(-1).label}, innings ${balls.at(-1).innings})` : '';
  const innNo = p.innings ?? null;

  if (!balls.length) return refusal('not_started');
  if (innNo && !pickInnings(card, innNo)) return refusal('not_started');

  switch (intent.intent) {
    case 'score': {
      const inn = pickInnings(card, innNo);
      if (!inn) return refusal('not_started');
      let ans = `${inn.battingTeam} ${inn.runs}/${inn.wickets} in ${inn.overs} overs (run rate ${inn.runRate}).`;
      if (!innNo && card.innings.length > 1 && card.current === 2) ans = `${card.innings[0].battingTeam} made ${card.innings[0].runs}/${card.innings[0].wickets}. ` + ans;
      return { answer: ans + (inn.complete ? '' : asOf), data: { runs: inn.runs, wickets: inn.wickets, overs: inn.overs } };
    }
    case 'top_scorer': {
      const pool = innNo ? [pickInnings(card, innNo)].filter(Boolean) : card.innings;
      const all = pool.flatMap((i) => i.batting.map((b) => ({ ...b, team: i.battingTeam })));
      const filtered = p.team ? all.filter((b) => b.team === p.team) : all;
      if (!filtered.length) return refusal('not_started');
      const top = [...filtered].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
      const ties = filtered.filter((b) => b.runs === top.runs && b.name !== top.name);
      return {
        answer: `Top scorer${innNo ? ` in innings ${innNo}` : ''}${p.team ? ` for ${p.team}` : ''}: ${fmtBat(top)} for ${top.team}.${ties.length ? ` Level with ${ties.map((t) => t.name).join(', ')}.` : ''}${asOf}`,
        data: { name: top.name, runs: top.runs, balls: top.balls },
      };
    }
    case 'best_bowler': {
      const pool = innNo ? [pickInnings(card, innNo)].filter(Boolean) : card.innings;
      const all = pool.flatMap((i) => i.bowling.map((b) => ({ ...b, team: i.bowlingTeam })));
      const filtered = p.team ? all.filter((b) => b.team === p.team) : all;
      if (!filtered.length) return refusal('not_started');
      const best = [...filtered].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs || b.legalBalls - a.legalBalls)[0];
      return { answer: `Best bowling${innNo ? ` in innings ${innNo}` : ''}: ${fmtBowl(best)} for ${best.team}.${asOf}`, data: { name: best.name, wickets: best.wickets, runs: best.runs } };
    }
    case 'run_rate': {
      const inn = pickInnings(card, innNo);
      let ans = `${inn.battingTeam}'s run rate is ${inn.runRate} (${count(inn.runs, 'run')} in ${inn.overs} overs).`;
      if (inn.target && !inn.complete) {
        const need = inn.target - inn.runs;
        const left = state.oversPerInnings * 6 - inn.legalBalls;
        ans += ` Required rate ${runRate(need, left)}: ${need} needed from ${count(left, 'ball')}.`;
      }
      return { answer: ans + asOf, data: { runRate: inn.runRate } };
    }
    case 'required_rate':
    case 'target': {
      const inn2 = card.innings[1];
      if (!inn2) {
        const i1 = card.innings[0];
        return { answer: `${i1.battingTeam} are batting first (${i1.runs}/${i1.wickets} in ${i1.overs}), so there is no target yet.${asOf}`, data: {} };
      }
      if (inn2.complete) return answerIntent({ intent: 'result' }, ctx);
      const need = inn2.target - inn2.runs;
      const left = state.oversPerInnings * 6 - inn2.legalBalls;
      return {
        answer: `${inn2.battingTeam} need ${count(need, 'run')} from ${count(left, 'ball')} to reach the target of ${inn2.target} (required rate ${runRate(need, left)}, current rate ${inn2.runRate}).${asOf}`,
        data: { target: inn2.target, need, ballsLeft: left, requiredRate: runRate(need, left) },
      };
    }
    case 'result': {
      if (card.complete) return { answer: `${card.result}.`, data: { result: card.result } };
      return { answer: `The match is still in progress, so there is no result yet. I can't predict the winner.${asOf}`, refused: true, reason: 'future' };
    }
    case 'last_over':
    case 'over_runs': {
      let inningsN;
      let overN;
      if (intent.intent === 'over_runs') {
        inningsN = innNo || card.current;
        overN = p.over;
      } else {
        const last = [...balls].reverse().find((b) => b.overComplete);
        if (!last) return { answer: `No over has been completed yet.${asOf}`, data: {} };
        inningsN = last.innings;
        overN = last.over;
      }
      const ob = balls.filter((b) => b.innings === inningsN && b.over === overN);
      if (!ob.length) return { ...refusal('no_data'), answer: `Over ${overN} of innings ${inningsN} hasn't been bowled.` };
      const runs = ob.reduce((s, b) => s + b.runs, 0);
      const wkts = ob.filter((b) => b.wicket).length;
      const seqStr = ob.map((b) => (b.wicket ? 'W' : b.extraType === 'wide' ? `${b.runs}wd` : b.extraType === 'noball' ? `${b.runs}nb` : b.extraType ? `${b.runs}${b.extraType === 'bye' ? 'b' : 'lb'}` : String(b.runs))).join(' ');
      const done = ob.some((b) => b.overComplete);
      return {
        answer: `Over ${overN} (innings ${inningsN}) by ${ob[0].bowler}${done ? '' : ', in progress'}: ${runs} run${runs === 1 ? '' : 's'}${wkts ? `, ${wkts} wicket${wkts > 1 ? 's' : ''}` : ''}. Balls: ${seqStr}.`,
        data: { innings: inningsN, over: overN, runs, wickets: wkts, bowler: ob[0].bowler },
      };
    }
    case 'partnership': {
      const inn = pickInnings(card, innNo);
      if (p.which === 'highest') {
        const best = [...inn.partnerships].sort((a, b) => b.runs - a.runs)[0];
        if (!best) return refusal('not_started');
        return { answer: `Highest partnership in innings ${inn.number}: ${count(best.runs, 'run')} off ${count(best.balls, 'ball')} between ${best.batters.join(' and ')}${best.current ? ' (still going)' : ''}.${asOf}`, data: best };
      }
      const cur = inn.partnerships.find((x) => x.current);
      if (!cur) return { answer: `Innings ${inn.number} is over. Its last partnership was ${count(inn.partnerships.at(-1)?.runs ?? 0, 'run')}.`, data: {} };
      return { answer: `Current partnership: ${count(cur.runs, 'run')} off ${count(cur.balls, 'ball')} between ${cur.batters.join(' and ')}.${asOf}`, data: cur };
    }
    case 'player_stats':
    case 'dismissal': {
      const name = p.player;
      const bat = card.innings.flatMap((i) => i.batting).find((b) => b.name === name);
      const bowl = card.innings.flatMap((i) => i.bowling).find((b) => b.name === name);
      if (intent.intent === 'dismissal') {
        if (!bat) return { answer: `${name} hasn't batted yet.${asOf}`, data: {} };
        return { answer: bat.out ? `${name} was out ${bat.howOut} for ${bat.runs} (${count(bat.balls, 'ball')}).` : `${name} is not out on ${bat.runs} (${count(bat.balls, 'ball')}).${asOf}`, data: bat };
      }
      const parts = [];
      if (bat) parts.push(`${bat.out ? 'scored' : 'batting on'} ${bat.runs}${bat.out ? '' : '*'} off ${count(bat.balls, 'ball')} (${count(bat.fours, 'four')}, ${bat.sixes} ${bat.sixes === 1 ? 'six' : 'sixes'}, strike rate ${bat.strikeRate})${bat.out ? `, out ${bat.howOut}` : ''}`);
      if (bowl) parts.push(`bowling ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs (economy ${bowl.economy})`);
      if (!parts.length) return { answer: `${name} is in the squad but hasn't batted or bowled yet.${asOf}`, data: {} };
      return { answer: `${name}: ${parts.join('; ')}.${asOf}`, data: { batting: bat || null, bowling: bowl || null } };
    }
    case 'compare_players': {
      const [a, b] = p.players;
      const stat = (n) => {
        const bat = card.innings.flatMap((i) => i.batting).find((x) => x.name === n);
        const bowl = card.innings.flatMap((i) => i.bowling).find((x) => x.name === n);
        return { n, bat, bowl };
      };
      const A = stat(a);
      const B = stat(b);
      const line = (s) =>
        `${s.n}: ${s.bat ? `${count(s.bat.runs, 'run')} off ${s.bat.balls} (SR ${s.bat.strikeRate})` : 'did not bat'}${s.bowl ? `, ${s.bowl.wickets}/${s.bowl.runs} bowling` : ''}`;
      let verdict = '';
      if (A.bat && B.bat && A.bat.runs !== B.bat.runs) verdict = ` ${A.bat.runs > B.bat.runs ? a : b} has more runs.`;
      else if (A.bowl && B.bowl && A.bowl.wickets !== B.bowl.wickets) verdict = ` ${A.bowl.wickets > B.bowl.wickets ? a : b} has more wickets.`;
      return { answer: `${line(A)}. ${line(B)}.${verdict}${asOf}`, data: { a: A, b: B } };
    }
    case 'extras': {
      const inn = pickInnings(card, innNo);
      const e = inn.extras;
      return { answer: `Extras in innings ${inn.number}: ${e.total} (${count(e.wide, 'wide')}, ${count(e.noball, 'no-ball')}, ${count(e.bye, 'bye')}, ${count(e.legbye, 'leg bye')}).${asOf}`, data: e };
    }
    case 'boundaries': {
      const pool = innNo ? [pickInnings(card, innNo)] : card.innings;
      let fours = 0;
      let sixes = 0;
      let who = '';
      for (const inn of pool) {
        for (const b of inn.batting) {
          if (p.player && b.name !== p.player) continue;
          fours += b.fours;
          sixes += b.sixes;
        }
      }
      if (p.player) who = ` by ${p.player}`;
      const scope = innNo ? ` in innings ${innNo}` : ' in the match';
      const kind = p.kind || 'all';
      const foursText = count(fours, 'four');
      const sixesText = `${sixes} ${sixes === 1 ? 'six' : 'sixes'}`;
      const ans = `${kind === 'sixes' ? sixesText : kind === 'fours' ? foursText : `${foursText} and ${sixesText}`}${who}${scope}.`;
      return { answer: ans.charAt(0).toUpperCase() + ans.slice(1) + asOf, data: { fours, sixes } };
    }
    case 'fall_of_wickets': {
      const inn = pickInnings(card, innNo);
      if (!inn.fallOfWickets.length) return { answer: `No wickets have fallen in innings ${inn.number}.${asOf}`, data: [] };
      return {
        answer: `${inn.battingTeam} have lost ${inn.wickets} wicket${inn.wickets === 1 ? '' : 's'}: ${inn.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.batter}, ${f.overs})`).join(', ')}.${asOf}`,
        data: inn.fallOfWickets,
      };
    }
    case 'best_over': {
      const inn = pickInnings(card, innNo);
      if (!inn.overRuns.length) return refusal('not_started');
      let max = -1;
      let at = 0;
      inn.overRuns.forEach((r, i) => {
        if (r > max) {
          max = r;
          at = i + 1;
        }
      });
      return { answer: `The most expensive over in innings ${inn.number} was over ${at}, with ${count(max, 'run')}.${asOf}`, data: { over: at, runs: max } };
    }
    default:
      return refusal(intent.params?.reason || 'no_data');
  }
}

export { oversLabel };
