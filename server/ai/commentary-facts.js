// Fact checks for commentary lines, on top of the basic ones in commentary.js.
// A line can use the right names and numbers and still be false ("Joseph finds a single" when
// Joseph is the bowler). These rules compare what the sentence claims with the ball.

/** The balls of a script, each with its idx and what happened before it. */
export function withFacts(script) {
  const batters = new Map(); // "innings:name" -> { runs, balls }
  const bowlers = new Set();
  return script.balls.map((b, idx) => {
    const prev = script.balls[idx - 1];
    const batKey = `${b.innings}:${b.batter}`;
    const bowlKey = `${b.innings}:${b.bowler}`;
    const before = batters.get(batKey) || { runs: 0, balls: 0 };
    const facts = {
      newBatter: before.balls === 0,
      offTheMark: before.runs === 0 && b.batRuns > 0,
      newBowler: !bowlers.has(bowlKey),
      startsInnings: !prev || prev.innings !== b.innings,
      startsOver: !prev || prev.overComplete,
      endsOver: b.overComplete,
      endsInnings: b.inningsComplete,
    };
    batters.set(batKey, { runs: before.runs + b.batRuns, balls: before.balls + 1 });
    bowlers.add(bowlKey);
    return { ...b, idx, facts };
  });
}

const HINTS_WICKET = /\b(breaks? through|breakthrough|gets? (his|the) (man|breakthrough)|sent back|pavilion|(?<!ball )bowled|falls)\b/i;
const OUT = /(?<!\b(close|closes|closing|play|plays|playing|played|squeeze|squeezes|squeezing) )\bout\b/i; // "plays out a dot" is fine
const INVENTED = /\b(at (first |second )?slip|covers|mid-?(on|off|wicket)|long-?(on|off)|fine leg|square leg|leg side|off side|third man|edges a|(the|an|inside|outside|top|thick) edge|yorker|bouncer|full toss|googly|century|milestone|record|km\/h|mph)\b/i;
const SCORES = '(?:finds?|takes?|adds?|gets? (?:a|an|one|two|three|four|six|off)|scores?|collects?|picks? up|picks? off|runs?(?! in)|steals?|sneaks?|snatches|grabs?|pushes|works?|earns?|completes?|scampers?|makes?)';
const RUN_WORDS = '(?:single|one|two|three|four|six|runs?|couple|brace|boundary|gap)';
const NUMBER = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/** First names and surnames of `person` that nobody else on this ball shares, as a regex part. */
function nameRegex(person, others) {
  const taken = new Set(others.filter(Boolean).flatMap((n) => n.split(' ')));
  const parts = person.split(' ').filter((p) => p.length > 2 && !taken.has(p));
  return parts.length ? `(?:${parts.join('|')})` : null;
}

/** Returns what is false in the line, or null. */
export function factProblem(t, b) {
  const has = (source) => new RegExp(source, 'i').test(t);
  const bowler = nameRegex(b.bowler, [b.batter, b.nonStriker]);
  const striker = nameRegex(b.batter, [b.bowler, b.nonStriker]);
  const partner = nameRegex(b.nonStriker, [b.batter, b.bowler]);
  if (INVENTED.test(t)) return 'invented detail';

  if (!b.wicket) {
    if (OUT.test(t) || HINTS_WICKET.test(t) || (bowler && has(`\\b${bowler} (strikes|dismisses|removes)\\b`))) return 'invented wicket';
    if (partner && has(`\\b${partner}\\b`) && !(striker && has(`\\b${striker}\\b`))) return 'non-striker named as the batter';
  }
  if (bowler && (has(`(?<!(?:off|from|against) (?:\\w+ )?)\\b${bowler} ${SCORES}\\b[^,.;!?]{0,25}\\b${RUN_WORDS}\\b(?! (?:past|wicket))`))) return 'bowler scoring';
  if (striker && has(`\\bdot(?: ball)? from (?:\\w+ )?${striker}\\b`)) return 'batter bowling a dot';
  if (bowler && (has(`\\b(?:single|runs|four|six|boundary) (?:for|by) (?:\\w+ )?${bowler}\\b`))) return 'bowler scoring';

  // runs named in the line
  const isDot = b.runs === 0 && !b.wicket;
  if (/\bsingle\b/i.test(t) && b.batRuns !== 1) return 'wrong runs: single';
  if (/\b(dots?|no runs?|scoreless|cannot score)\b/i.test(t) && b.runs !== 0) return 'wrong runs: dot';
  if (isDot && /\brotat\w+/i.test(t)) return 'wrong runs: strike rotated';
  for (const m of t.matchAll(/\b(one|two|three|four|five|six) (?:\w+ )?(?:runs?|byes?|leg[- ]byes?)\b/gi)) {
    if (![b.runs, b.batRuns, b.extraRuns, b.score.need].includes(NUMBER[m[1].toLowerCase()])) return `wrong runs: ${m[0]}`;
  }
  if (['wide', 'noball'].includes(b.extraType) && !b.batRuns && striker && has(`\\b${striker} ${SCORES}\\b`)) return 'extra given to the batter';

  if (/\bcha(se|sing)\b|\btarget\b/i.test(t) && !b.score.target) return 'no chase in this innings';
  if (/\b(wins|won|seals?)\b/i.test(t) && !(b.matchComplete && b.score.runs >= b.score.target)) return 'match not won';
  if (/\b(keep\w*|retain\w*|farm\w*) (the )?strike\b/i.test(t) || (/\brotat\w+/i.test(t) && b.runs % 2 === 0)) return 'wrong strike';

  // claims about the situation, when the ball carries its facts
  const f = b.facts;
  if (!f) return null;
  if (/\boff the mark\b/i.test(t) && !f.offTheMark) return 'not off the mark now';
  if (/\b(new batter|new man|comes in\b(?! to bowl)|walks in|arrives|first ball faced)\b/i.test(t) && !f.newBatter) return 'not a new batter';
  if (/\b(into the attack|his spell|first over)\b/i.test(t) && !f.newBowler) return 'not new to the attack';
  if (/\b(starts?|begins?|opens?)\b[^,.;!?]{0,12}\bover\b(?! the)/i.test(t) && !f.startsOver) return 'not the start of the over';
  if (/\b(ends?|finish\w*|clos\w+|complet\w+|conclud\w+|wraps?|last ball|final ball)\b[^,.;!?]{0,20}\bover\b(?! the)/i.test(t) && !f.endsOver) return 'not the end of the over';
  if (/\b(starts?|begins?|opens?)\b[^,.;!?]{0,12}\b(innings|chase)\b|\bchase begins\b/i.test(t) && !f.startsInnings) return 'not the start of the innings';
  if (/\b(ends?|finish\w*|clos\w+|complet\w+)\b[^,.;!?]{0,12}(?<!\b(his|to his) )\b(innings|things off)\b/i.test(t) && !f.endsInnings) return 'not the end of the innings';
  return null;
}

// ---------- repetition ----------
// Rules for one match (~220 balls): no sentence pattern twice, and no opening more than MAX_OPENING times.
const MAX_OPENING = 5;
const opening = (p) => p.split(' ').slice(0, 3).join(' '); // "x takes a"
/** The sentence without its names and numbers: "Bhati takes a single off Joseph" -> "x takes a single off x". */
export function pattern(text, b) {
  const words = new Set([b.batter, b.nonStriker, b.bowler, b.wicket?.fielder, b.battingTeam, b.bowlingTeam].filter(Boolean).flatMap((n) => n.toLowerCase().split(' ')));
  return text.toLowerCase().replace(/[\u2010-\u2015]/g, '-').replace(/[^a-z0-9/ -]/g, '').split(/\s+/)
    .map((w) => (words.has(w) ? 'x' : /\d|^(twen|thir|for|fif|six|seven|eigh|nine)t(y|een)|hundred/.test(w) ? '#' : w))
    .join(' ').replace(/x( x)+/g, 'x');
}

/** Counts the patterns and openings used in one match. add() returns false when the line is a repeat. */
export function repetitionGuard() {
  const patterns = new Set();
  const openings = new Map();
  return {
    patterns,
    add(text, b) {
      const p = pattern(text, b);
      const n = openings.get(opening(p)) || 0;
      if (patterns.has(p) || n >= MAX_OPENING) return false;
      patterns.add(p);
      openings.set(opening(p), n + 1);
      return true;
    },
  };
}

/** Indexes of lines that repeat an earlier line of the match. */
export function repeatedLines(balls, lines) {
  const guard = repetitionGuard();
  return balls.filter((b) => lines[b.idx] && !guard.add(lines[b.idx], b)).map((b) => b.idx);
}
