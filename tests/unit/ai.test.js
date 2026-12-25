import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLine, templateLine } from '../../server/ai/commentary.js';
import { validateIntent, ruleIntent, resolvePlayer } from '../../server/ai/ask.js';
import { answerIntent } from '../../server/ai/stats.js';
import { createMatch, applyDelivery } from '../../server/match/engine.js';
import { getScript, allScripts } from '../../server/match/scripts.js';

const s = getScript('s1-run-fest');
const roster = s.config.teams.flatMap((t) => t.players);
const teams = s.config.teams.map((t) => t.name);
const find = (pred) => ({ ...s.balls.find(pred), idx: 0 });
const surname = (n) => n.split(' ').at(-1);

test('template commentary is valid for every scripted ball of every script', () => {
  for (const sc of allScripts()) {
    const r = sc.config.teams.flatMap((t) => t.players);
    sc.balls.forEach((b, idx) => {
      const line = templateLine({ ...b, idx });
      assert.equal(validateLine(line, b, r), null, `${sc.id}#${idx} ${b.event}: ${line}`);
    });
  }
});

test('validator rejects invented facts', () => {
  const dot = find((b) => b.event === 'dot');
  const six = find((b) => b.event === 'six');
  const four = find((b) => b.event === 'four');
  const wkt = find((b) => b.event === 'wicket');
  const other = roster.find((n) => ![dot.batter, dot.bowler, dot.nonStriker].includes(n));
  assert.match(validateLine(`SIX! ${surname(dot.batter)} launches it into the stands.`, dot, roster), /six/);
  assert.match(validateLine(`${surname(dot.bowler)} strikes, ${surname(dot.batter)} is caught behind!`, dot, roster), /invented wicket/);
  assert.match(validateLine(`${surname(dot.batter)} defends, that is his 47th dot ball today.`, dot, roster), /number/);
  assert.match(validateLine(`${surname(other)} watches as ${surname(dot.batter)} defends calmly.`, dot, roster), /name/);
  assert.match(validateLine(`${surname(six.batter)} pushes it gently into the gap.`, six, roster), /six not mentioned/);
  assert.match(validateLine(`${surname(four.batter)} nudges it softly to the off side.`, four, roster), /four not mentioned/);
  assert.match(validateLine(`${surname(wkt.batter)} plays and misses, lovely bowling.`, wkt, roster), /wicket not mentioned/);
  assert.equal(validateLine(`What a hit! ${surname(six.batter)} sends ${surname(six.bowler)} for a massive six!`, six, roster), null);
  assert.match(validateLine('<script>alert(1)</script> nice shot there', dot, roster), /markup/);
});

test('LLM intent output is validated against the allow-list and squads', () => {
  const name = roster[0];
  assert.deepEqual(validateIntent({ intent: 'top_scorer', params: { innings: 1 } }, roster, teams), { intent: 'top_scorer', params: { innings: 1 } });
  assert.equal(validateIntent({ intent: 'run_code', params: {} }, roster, teams), null, 'unknown intent');
  assert.equal(validateIntent({ intent: 'top_scorer', params: { answer: 'X scored 500' } }, roster, teams), null, 'extra fields rejected');
  assert.equal(validateIntent({ intent: 'top_scorer', params: { innings: 7 } }, roster, teams), null);
  assert.equal(validateIntent('DROP TABLE balls', roster, teams), null);
  assert.deepEqual(validateIntent({ intent: 'player_stats', params: { player: 'Virat Kohli' } }, roster, teams), { intent: 'unsupported', params: { reason: 'unknown_player' } });
  assert.equal(validateIntent({ intent: 'player_stats', params: { player: surname(name) } }, roster, teams).params.player, name);
  assert.equal(validateIntent({ intent: 'compare_players', params: { players: [name, name] } }, roster, teams).intent, 'unsupported');
});

test('player names resolve by full name or unique surname only', () => {
  assert.equal(resolvePlayer(roster[3].toUpperCase(), roster), roster[3]);
  assert.equal(resolvePlayer(surname(roster[3]), roster), roster[3]);
  assert.equal(resolvePlayer('Nobody', roster), null);
});

test('rule parser covers common questions and refuses the rest', () => {
  const cases = {
    'who is the top scorer': 'top_scorer',
    'best bowler?': 'best_bowler',
    'run rate': 'run_rate',
    'required rate': 'required_rate',
    'last over': 'last_over',
    'runs in over 5': 'over_runs',
    'current partnership': 'partnership',
    'how many extras': 'extras',
    'how many sixes': 'boundaries',
    'fall of wickets': 'fall_of_wickets',
    "what's the score": 'score',
    'who will win': 'unsupported',
    'who is the low scorer': 'unsupported',
    'worst bowler?': 'unsupported',
    'who won the world cup': 'unsupported',
    'what is the capital of France': 'unsupported',
  };
  for (const [q, intent] of Object.entries(cases)) assert.equal(ruleIntent(q, roster, teams).intent, intent, q);
  // refused by the rules themselves, so the LLM is never asked and can't give a wrong reason
  assert.equal(ruleIntent('who is the low scorer', roster, teams).params.reason, 'not_supported');
});

test('"how are they placed" questions give the score without AI', () => {
  const score = [
    'how are the batting side placed right now?', // missed by the real AI on 23 Dec
    'how is the batting team placed at the moment?',
    'where do the batting side stand now?',
    'what position are the batting team in?',
    'how are they getting on out there?',
    `how are ${teams[0]} looking?`,
  ];
  for (const q of score) assert.deepEqual(ruleIntent(q, roster, teams), { intent: 'score', params: { innings: null } }, q);
  // close neighbours keep their own answer
  assert.equal(ruleIntent('how is the current stand going?', roster, teams).intent, 'partnership');
  assert.equal(ruleIntent(`how is ${roster[0]} looking?`, roster, teams).intent, 'player_stats');
  assert.equal(ruleIntent('are they going to win?', roster, teams).intent, 'unsupported');
  assert.equal(ruleIntent('how is the weather looking?', roster, teams).intent, 'unsupported');
});

test('provider reply parsing: plain JSON, <think> blocks and surrounding prose', async () => {
  const { extractJson } = await import('../../server/ai/provider.js');
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('<think>let me see {x}</think>\n{"allow": false}'), { allow: false });
  assert.deepEqual(extractJson('Sure! Here it is: {"lines": []} hope that helps'), { lines: [] });
  assert.throws(() => extractJson('no json here'));
});

test('committed AI commentary seed: every line matches its script and passes the validator', async () => {
  const { readSeed, SEED_FILE, scriptFingerprint, validateLine } = await import('../../server/ai/commentary.js');
  const { allScripts } = await import('../../server/match/scripts.js');
  const seed = readSeed(SEED_FILE);
  if (!seed) return; // no seed file yet: the server falls back to templates
  let lines = 0;
  for (const s of allScripts(20)) {
    const entry = seed.scripts?.[s.id];
    if (!entry) continue;
    assert.equal(entry.fingerprint, scriptFingerprint(s), `${s.id}: seed was written for a different script`);
    const roster = s.config.teams.flatMap((t) => t.players);
    for (const [idx, text] of Object.entries(entry.lines)) {
      assert.equal(validateLine(text, s.balls[Number(idx)], roster), null, `${s.id} #${idx}: ${text}`);
      lines++;
    }
  }
  assert.ok(lines >= 0); // an empty or partial file is allowed: missing balls use template lines
});

test('an LLM boundaries intent is always answered with both fours and sixes', () => {
  const s = getScript(allScripts(20)[0].id, 20);
  const roster = s.config.teams.flatMap((t) => t.players);
  const teams = s.config.teams.map((t) => t.name);
  const it = validateIntent({ intent: 'boundaries', params: { kind: 'fours' } }, roster, teams);
  assert.equal(it.params.kind, 'all');
});

test('rule parser: "maximum" means six', () => {
  const s = getScript(allScripts(20)[0].id, 20);
  const roster = s.config.teams.flatMap((t) => t.players);
  const teams = s.config.teams.map((t) => t.name);
  const it = ruleIntent('has anyone hit a maximum yet?', roster, teams);
  assert.equal(it.intent, 'boundaries');
  assert.equal(it.params.kind, 'sixes');
});

test('validator rejects swapped roles (bowler hitting, batter bowling)', () => {
  const s = getScript(allScripts(20)[0].id, 20);
  const roster = s.config.teams.flatMap((t) => t.players);
  const b = s.balls.find((x) => x.batRuns === 6 && !x.extraType && !x.wicket);
  const bowlerSur = b.bowler.split(' ').at(-1);
  const batterSur = b.batter.split(' ').at(-1);
  assert.equal(validateLine(`${b.bowler} sends a flying six over the rope!`, b, roster), 'bowler batting');
  assert.equal(validateLine(`${batterSur} delivers a six, what a hit!`, b, roster), 'batter bowling');
  assert.equal(validateLine(`${batterSur} launches ${bowlerSur} for a huge six!`, b, roster), null);
});

test('provider: a rate-limited model falls through to the next one in the list', async () => {
  const { createProvider } = await import('../../server/ai/provider.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const { model } = JSON.parse(init.body);
    calls.push(model);
    if (model === 'm-first') return new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"allow": true}' } }] }), { status: 200 });
  };
  try {
    const p = createProvider({ aiEnabled: true, groqApiKey: 'test-key', groqBaseUrl: 'http://ai.invalid', aiDailyRequestBudget: 5 });
    assert.deepEqual(await p.json({ model: 'm-first,m-second', system: 's', user: 'u' }), { allow: true });
    assert.deepEqual(calls, ['m-first', 'm-second']);
    // m-first is now cooling down: it is skipped without a request
    await p.json({ model: 'm-first,m-second', system: 's', user: 'u' });
    assert.deepEqual(calls, ['m-first', 'm-second', 'm-second']);
    assert.deepEqual(Object.keys(p.status().coolingDown), ['m-first']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('validator: numbers in words, misspelled names and more batting verbs', async () => {
  const { wordsToDigits } = await import('../../server/ai/commentary.js');
  assert.equal(wordsToDigits('fifty\u2011nine, seventeen, 102 for four, that one'), '59, 17, 102 for 4, that one');
  const s = getScript(allScripts(20)[0].id, 20);
  const roster = s.config.teams.flatMap((t) => t.players);
  const b = s.balls.find((x) => x.batRuns === 0 && !x.extraType && !x.wicket && x.score.runs > 30);
  const ba = b.batter.split(' ').at(-1);
  const bo = b.bowler.split(' ').at(-1);
  assert.equal(validateLine(`${ba} defends, dot ball, total ninety-nine.`, b, roster), b.score.runs === 99 ? null : 'number 99');
  const typo = ba.slice(0, -1) + (ba.endsWith('a') ? 'e' : 'a');
  assert.match(validateLine(`${typo} defends, dot ball.`, b, roster), /misspelled name/);
  assert.equal(validateLine(`${bo} rockets one past the bat, dot ball.`, b, roster), 'bowler batting');
  assert.equal(validateLine(`${ba} leaves that one alone, dot ball off ${bo}.`, b, roster), null);
});

test('provider: Groq then Gemini, daily-limit 429s are skipped until reset, commentary keeps the reserve', async () => {
  const { createProvider } = await import('../../server/ai/provider.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  let groqRemaining = 50;
  globalThis.fetch = async (url, init) => {
    const { model, reasoning_effort: effort } = JSON.parse(init.body);
    calls.push({ host: new URL(url).host, model, effort, auth: init.headers.authorization });
    if (model === 'g-daily') return new Response('{"error":{"message":"Rate limit reached (RPD): Limit 100, Used 100"}}', { status: 429, headers: { 'retry-after': '864' } });
    const headers = new Headers();
    if (url.includes('groq.test')) headers.set('x-ratelimit-remaining-requests', String(groqRemaining));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' } }], usage: { total_tokens: 10 } }), { status: 200, headers });
  };
  try {
    const p = createProvider({ aiEnabled: true, groqApiKey: 'gk', geminiApiKey: 'mk', groqBaseUrl: 'http://groq.test', geminiBaseUrl: 'http://gemini.test', aiDailyRequestBudget: 95, geminiDailyRequestBudget: 200, aiReserveForLive: 30 });
    // 1) Groq daily limit -> Gemini answers, with its own key and the lowest reasoning setting
    assert.deepEqual(await p.json({ model: 'g-daily,gemini:gemini-2.5-flash-lite', system: 's', user: 'u' }), { ok: true });
    assert.deepEqual(calls.map((c) => c.host), ['groq.test', 'gemini.test']);
    assert.equal(calls[1].auth, 'Bearer mk');
    assert.equal(calls[1].effort, 'none');
    // 2) the daily-limited model is skipped (no request) for at least 15 minutes
    await p.json({ model: 'g-daily,gemini:gemini-2.5-flash-lite', system: 's', user: 'u' });
    assert.equal(calls.length, 3);
    assert.ok(Date.parse(p.status().coolingDown['g-daily']) - Date.now() >= 14 * 60 * 1000);
    // 3) commentary may not use a Groq model whose remaining quota is unknown or within the reserve
    await assert.rejects(p.json({ model: 'g-ok', purpose: 'commentary', system: 's', user: 'u' }), /reserved/);
    assert.equal(calls.length, 3, 'unknown remaining: no request');
    groqRemaining = 30;
    await p.json({ model: 'g-ok', system: 's', user: 'u' }); // Ask learns remaining = 30
    await assert.rejects(p.json({ model: 'g-ok', purpose: 'commentary', system: 's', user: 'u' }), /reserved/);
    assert.equal(calls.length, 4, 'no request was sent for the reserved quota');
    assert.deepEqual(await p.json({ model: 'g-ok', system: 's', user: 'u' }), { ok: true });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Ask answers say "1 run" and "1 ball", never "1 runs", after every ball of every script', () => {
  const plain = ['score', 'top_scorer', 'best_bowler', 'run_rate', 'required_rate', 'last_over', 'partnership', 'extras', 'boundaries', 'best_over'];
  let singular = 0;
  for (const sc of allScripts()) {
    const state = createMatch(sc.config);
    const balls = [];
    for (const outcome of sc.outcomes) {
      balls.push({ ...applyDelivery(state, outcome), label: '0.1' });
      const { batter, bowler } = balls.at(-1);
      const intents = [
        ...plain.map((intent) => ({ intent })),
        { intent: 'partnership', params: { which: 'highest' } },
        { intent: 'player_stats', params: { player: batter } },
        { intent: 'dismissal', params: { player: batter } },
        { intent: 'compare_players', params: { players: [batter, bowler] } },
      ];
      for (const i of intents) {
        const { answer } = answerIntent(i, { state, balls });
        assert.doesNotMatch(answer, /(?<![\d.])1 (runs|balls|fours|sixes|wides|no-balls|byes|leg byes|wickets)\b/, i.intent);
        if (/(?<![\d.])1 (run|ball)\b/.test(answer)) singular++;
      }
    }
  }
  assert.ok(singular > 0);
});
