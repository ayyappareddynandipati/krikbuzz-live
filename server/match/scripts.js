// Seeded, deterministic match scripts.
// A script is a full T20 match (both innings) generated from a seed with
// the scoring engine. Same seed => same balls, forever. That is what lets us
// pre-generate AI commentary once per scripted ball and reuse it every loop.
import { createMatch, applyDelivery } from './engine.js';

// Small fast seeded PRNG (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(r, list) {
  return list[Math.floor(r() * list.length)];
}

function weighted(r, table) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of table) {
    if ((x -= w) < 0) return v;
  }
  return table[table.length - 1][0];
}

// Fictional teams and players (no real people).
export const TEAMS = [
  { name: 'Konkan Kites', short: 'KOK', players: ['Arjun Varkey', 'Ishaan Bhosle', 'Neel Kamath', 'Rohan Dsouza', 'Kabir Naik', 'Tejas Parab', 'Omkar Sawant', 'Yash Gawde', 'Pranav Rane', 'Siddhant Mhatre', 'Aditya Kudva'] },
  { name: 'Deccan Dynamos', short: 'DEC', players: ['Vihaan Reddy', 'Sai Kiran Goud', 'Harsha Vardhan', 'Nikhil Rao', 'Aryan Chary', 'Manoj Yadagiri', 'Srikar Palle', 'Akhil Bandi', 'Tarun Nallapu', 'Rahul Kotha', 'Varun Peddi'] },
  { name: 'Thar Falcons', short: 'THF', players: ['Devraj Rathore', 'Kunal Shekhawat', 'Ayaan Bhati', 'Mohit Choudhary', 'Raghav Sisodia', 'Hemant Jakhar', 'Lakshya Poonia', 'Chirag Godara', 'Parth Saini', 'Anirudh Meena', 'Jatin Beniwal'] },
  { name: 'Malabar Monsoons', short: 'MAL', players: ['Abhinav Menon', 'Sreeram Pillai', 'Joel Thomas', 'Akash Nambiar', 'Fahad Kutty', 'Vishnu Panicker', 'Gokul Warrier', 'Nithin Kurup', 'Arun Mathew', 'Shyam Unni', 'Basil Joseph'] },
  { name: 'Nilgiri Knights', short: 'NIL', players: ['Karthik Sundaram', 'Pradeep Arumugam', 'Vignesh Selvam', 'Dinesh Murali', 'Hari Ramasamy', 'Surya Ganesan', 'Balaji Natarajan', 'Ashwin Kannan', 'Gautham Velu', 'Prakash Mani', 'Ramesh Chandran'] },
  { name: 'Vindhya Vipers', short: 'VIN', players: ['Utkarsh Tiwari', 'Shubham Dubey', 'Ankit Pandey', 'Saurabh Mishra', 'Ritesh Shukla', 'Abhay Tripathi', 'Gaurav Awasthi', 'Nitin Bajpai', 'Pankaj Dwivedi', 'Rajat Upadhyay', 'Vivek Chaturvedi'] },
  { name: 'Sundarban Tigers', short: 'SUN', players: ['Arnab Ghoshal', 'Sayan Mitra', 'Debojit Paul', 'Rishav Sarkar', 'Anirban Dey', 'Subhro Basak', 'Tanmay Pal', 'Koustav Saha', 'Pritam Halder', 'Soumik Nandi', 'Joydeep Kar'] },
  { name: 'Ganga Gliders', short: 'GAN', players: ['Aman Srivastava', 'Kshitij Sinha', 'Mayank Prasad', 'Harshit Jha', 'Prince Ranjan', 'Satyam Thakur', 'Ravi Kashyap', 'Abhishek Pathak', 'Sumit Lal', 'Deepak Choubey', 'Rohit Sahay'] },
];

// Outcome weights per legal ball by phase. Profiles scale them.
const BASE = {
  powerplay: { dot: 36, one: 30, two: 7, three: 1, four: 15, six: 5, wicket: 4.5 },
  middle: { dot: 33, one: 38, two: 9, three: 1, four: 9, six: 4, wicket: 4.5 },
  death: { dot: 28, one: 32, two: 9, three: 1, four: 14, six: 10, wicket: 7 },
};

export const PROFILES = {
  'run-fest': { title: 'Run Fest', mult: [{ four: 1.35, six: 1.6, wicket: 0.7, dot: 0.85 }, { four: 1.35, six: 1.6, wicket: 0.75, dot: 0.85 }], extras: 0.045,
    accept: (s) => s.innings[0].runs >= 190 && s.innings[1].runs >= 170 },
  collapse: { title: 'Top-order Collapse', mult: [{ wicket: 2.2, four: 0.8, six: 0.6, dot: 1.2 }, { wicket: 0.7, four: 1.3, six: 1.4 }], extras: 0.05,
    accept: (s) => s.innings[0].endReason === 'all out' && s.innings[0].runs <= 125 && s.innings[1].endReason === 'target reached' && s.innings[1].legalBalls <= 96 },
  thriller: { title: 'Last-over Thriller', mult: [{}, {}], extras: 0.05,
    accept: (s) => s.innings[1].legalBalls > 114 && Math.abs(s.innings[0].runs - s.innings[1].runs) <= 4 },
  'bowlers-day': { title: "Bowlers' Day", mult: [{ wicket: 1.4, four: 0.7, six: 0.5, dot: 1.3 }, { wicket: 1.4, four: 0.7, six: 0.5, dot: 1.3 }], extras: 0.09,
    accept: (s) => s.innings[0].runs <= 150 && s.winner === s.innings[0].battingTeam && s.innings.reduce((t, i) => t + Object.values(i.extras).reduce((a, b) => a + b, 0), 0) >= 15 },
  'chase-masterclass': { title: 'Chase Masterclass', mult: [{ four: 1.1 }, { four: 1.4, six: 1.5, wicket: 0.6 }], extras: 0.05,
    accept: (s) => s.innings[0].runs >= 175 && s.innings[1].endReason === 'target reached' && s.innings[1].legalBalls <= 114 },
};

// Which scripts exist. Seeds are fixed so the content is stable across deploys.
export const SCRIPT_DEFS = [
  { id: 's1-run-fest', profile: 'run-fest', seed: 1101, teams: [0, 1] },
  { id: 's2-collapse', profile: 'collapse', seed: 2202, teams: [2, 3] },
  { id: 's3-thriller', profile: 'thriller', seed: 3303, teams: [4, 5] },
  { id: 's4-bowlers-day', profile: 'bowlers-day', seed: 4404, teams: [6, 7] },
  { id: 's5-chase', profile: 'chase-masterclass', seed: 5505, teams: [3, 0] },
];

function phaseOf(over, totalOvers) {
  if (over <= Math.round(totalOvers * 0.3)) return 'powerplay';
  if (over > totalOvers - Math.round(totalOvers * 0.25)) return 'death';
  return 'middle';
}

function teamConfig(team, r) {
  const bowlers = team.players.slice(6); // last five are the bowlers
  const rotation = [...bowlers];
  for (let i = rotation.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [rotation[i], rotation[j]] = [rotation[j], rotation[i]];
  }
  return { name: team.name, short: team.short, players: team.players, bowlers, rotation };
}

function sampleOutcome(r, state, profile) {
  const inn = state.innings[state.current];
  const over = Math.floor(inn.legalBalls / 6) + 1;
  const phase = phaseOf(over, state.oversPerInnings);
  const mult = profile.mult[state.current] || {};
  const bowling = state.teams[state.current === 0 ? 1 : 0];
  const fielder = () => pick(r, bowling.players);

  // extras first
  if (r() < profile.extras) {
    const kind = weighted(r, [['wide', 50], ['noball', 15], ['legbye', 22], ['bye', 13]]);
    if (kind === 'wide') return { extraType: 'wide', batRuns: 0, extraRuns: weighted(r, [[1, 85], [2, 8], [5, 7]]) };
    if (kind === 'noball') {
      const batRuns = weighted(r, [[0, 35], [1, 35], [2, 5], [4, 15], [6, 10]]);
      return { extraType: 'noball', batRuns, extraRuns: 1 };
    }
    return { extraType: kind, batRuns: 0, extraRuns: weighted(r, [[1, 70], [2, 12], [4, 18]]) };
  }

  const w = BASE[phase];
  const table = Object.entries(w).map(([k, v]) => [k, v * (mult[k] ?? 1)]);
  const kind = weighted(r, table);
  const runs = { dot: 0, one: 1, two: 2, three: 3, four: 4, six: 6 };
  if (kind !== 'wicket') return { extraType: null, batRuns: runs[kind], extraRuns: 0 };

  const how = weighted(r, [['caught', 55], ['bowled', 20], ['lbw', 12], ['run out', 8], ['stumped', 5]]);
  if (how === 'run out') {
    const completed = weighted(r, [[0, 50], [1, 50]]);
    return { extraType: null, batRuns: completed, extraRuns: 0, wicket: { kind: 'run out', out: r() < 0.6 ? 'striker' : 'nonStriker', fielder: fielder() } };
  }
  const f = how === 'caught' ? fielder() : how === 'stumped' ? bowling.players[5] : null; // player 6 keeps wicket
  return { extraType: null, batRuns: 0, extraRuns: 0, wicket: { kind: how, out: 'striker', fielder: f } };
}

function simulateOnce(def, seed, oversPerInnings) {
  const r = rng(seed);
  const profile = PROFILES[def.profile];
  const teams = def.teams.map((t) => teamConfig(TEAMS[t], r));
  const config = { oversPerInnings, teams };
  const state = createMatch(config);
  const outcomes = [];
  const balls = [];
  let guard = 0;
  while (!state.complete && guard++ < 2000) {
    const o = sampleOutcome(r, state, profile);
    const ball = applyDelivery(state, o);
    outcomes.push(o);
    balls.push(ball);
  }
  return { state, config, outcomes, balls };
}

const cache = new Map();

/**
 * Build a script deterministically. We try seeds seed, seed+1, ... until the
 * match matches the profile's shape (e.g. a real last-over thriller).
 */
export function buildScript(def, oversPerInnings = 20) {
  const key = `${def.id}:${oversPerInnings}`;
  if (cache.has(key)) return cache.get(key);
  const profile = PROFILES[def.profile];
  let chosen = null;
  let usedSeed = def.seed;
  for (let i = 0; i < 400; i++) {
    const res = simulateOnce(def, def.seed + i, oversPerInnings);
    if (oversPerInnings !== 20 || profile.accept(res.state)) {
      chosen = res;
      usedSeed = def.seed + i;
      break;
    }
    chosen ||= res;
  }
  const script = {
    id: def.id,
    title: PROFILES[def.profile].title,
    seed: usedSeed,
    config: chosen.config,
    outcomes: chosen.outcomes,
    balls: chosen.balls, // resolved ball records (idx = array index)
    result: chosen.state.result,
  };
  cache.set(key, script);
  return script;
}

export function getScript(id, oversPerInnings = 20) {
  const def = SCRIPT_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`unknown script ${id}`);
  return buildScript(def, oversPerInnings);
}

export function allScripts(oversPerInnings = 20) {
  return SCRIPT_DEFS.map((d) => buildScript(d, oversPerInnings));
}

/** Seeded shuffle of script ids for one "cycle" of loops. */
export function scriptOrder(cycleSeed) {
  const r = rng(cycleSeed);
  const ids = SCRIPT_DEFS.map((d) => d.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

/** Which script plays in loop n (1-based)? Random order, no back-to-back repeat. */
export function scriptForLoop(loop) {
  const n = SCRIPT_DEFS.length;
  const cycle = Math.floor((loop - 1) / n);
  const order = cycleOrder(cycle);
  return order[(loop - 1) % n];
}

function cycleOrder(cycle) {
  const order = scriptOrder(9000 + cycle);
  if (cycle > 0) {
    // Avoid replaying the same match twice in a row across cycles.
    // (The swap only touches items 0 and 1, so the previous cycle's last item is unchanged.)
    const prevLast = scriptOrder(9000 + cycle - 1).at(-1);
    if (order[0] === prevLast) [order[0], order[1]] = [order[1], order[0]];
  }
  return order;
}
