// Generates one real AI commentary line for every scripted ball and saves them in
// server/ai/commentary-seed.json (committed). The server copies that file into any new
// database at startup, so a deployment never spends LLM requests on commentary.
//
//   node scripts/generate-commentary.js [--max-balls 80] [--max-requests 40]
//
// - Whole overs per request (up to --max-balls balls), through the shared provider:
//   Groq models first, then Gemini (AI_MODEL_COMMENTARY).
// - purpose "commentary": each model's last AI_RESERVE_FOR_LIVE requests are never used here,
//   so Ask and moderation always keep quota.
// - Every line is checked by the strict validator before it is kept.
// - Stops (and has already saved) when every model is rate limited for more than 2 minutes,
//   e.g. a daily limit. Run it again later: it resumes from the file.
// Needs GROQ_API_KEY and/or GEMINI_API_KEY in .env (never printed).
import { writeFileSync } from 'node:fs';
import { config } from '../server/config.js';
import { allScripts } from '../server/match/scripts.js';
import { SYSTEM, buildUser, parseReply, scriptFingerprint, readSeed, SEED_FILE } from '../server/ai/commentary.js';
import { createProvider } from '../server/ai/provider.js';

const arg = (name, def) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : def);
const MAX_BALLS = Number(arg('max-balls', 80));
const MAX_REQUESTS = Number(arg('max-requests', 40));
const MAX_ATTEMPTS = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const provider = createProvider({ aiEnabled: true });
if (!provider) {
  console.error('No GROQ_API_KEY or GEMINI_API_KEY in .env');
  process.exit(1);
}
const MODELS = config.aiModelCommentary.split(',').map((m) => m.trim());

// ----- resume from the file -----
const scripts = allScripts(config.oversPerInnings);
const total = scripts.reduce((n, s) => n + s.balls.length, 0);
const seed = readSeed() || {};
seed.version = 1;
seed.note = 'AI commentary, one line per scripted ball, generated offline by scripts/generate-commentary.js and checked by validateLine(). Seeded into MongoDB at startup.';
seed.scripts ||= {};
for (const s of scripts) {
  const fp = scriptFingerprint(s);
  if (seed.scripts[s.id]?.fingerprint !== fp) seed.scripts[s.id] = { fingerprint: fp, title: s.title, total: s.balls.length, lines: {}, models: {} };
}
const count = () => scripts.reduce((n, s) => n + Object.keys(seed.scripts[s.id].lines).length, 0);
const save = () => {
  seed.generatedAt = new Date().toISOString();
  seed.complete = count() === total;
  writeFileSync(SEED_FILE, JSON.stringify(seed, null, 1) + '\n');
};

// ----- batches of whole overs -----
const attempts = new Map();
function nextBatch() {
  for (const s of scripts) {
    const lines = seed.scripts[s.id].lines;
    const overs = new Map();
    s.balls.forEach((b, idx) => {
      if (lines[idx] || (attempts.get(`${s.id}:${idx}`) || 0) >= MAX_ATTEMPTS) return;
      const k = `${b.innings}.${b.over}`;
      if (!overs.has(k)) overs.set(k, []);
      overs.get(k).push({ ...b, idx });
    });
    const batch = [];
    for (const balls of overs.values()) {
      if (batch.length && batch.length + balls.length > MAX_BALLS) break;
      batch.push(...balls);
    }
    if (batch.length) return { script: s, balls: batch, roster: s.config.teams.flatMap((t) => t.players) };
  }
  return null;
}

let requests = 0;
const rejected = {};
save();
log(`start: ${count()}/${total} balls already have AI lines; models ${MODELS.join(' > ')}; reserve ${config.aiReserveForLive} requests/model for Ask and moderation`);
while (requests < MAX_REQUESTS) {
  const job = nextBatch();
  if (!job) break;
  // stop instead of retrying when no model is usable soon (daily limits, reserve reached)
  const usable = MODELS.filter((m) => !provider.blocked(m, 'commentary'));
  if (!usable.length) {
    const cd = provider.status().coolingDown;
    const soonest = Math.min(...Object.values(cd).map((t) => Date.parse(t)));
    if (Number.isFinite(soonest) && soonest - Date.now() <= 120000) {
      log(`all models briefly rate limited, waiting ${Math.ceil((soonest - Date.now()) / 1000)} s`);
      await sleep(Math.max(1000, soonest - Date.now() + 500));
      continue;
    }
    log('stopping: every model is at its daily limit or its reserve', JSON.stringify(cd));
    break;
  }
  for (const b of job.balls) attempts.set(`${job.script.id}:${b.idx}`, (attempts.get(`${job.script.id}:${b.idx}`) || 0) + 1);
  requests++;
  let out;
  try {
    out = await provider.json({ model: MODELS, purpose: 'commentary', system: SYSTEM, user: buildUser(job.balls), maxTokens: Math.min(4000, 45 * job.balls.length + 500), timeoutMs: 90000, temperature: 0.8 });
  } catch (e) {
    for (const b of job.balls) attempts.set(`${job.script.id}:${b.idx}`, attempts.get(`${job.script.id}:${b.idx}`) - 1); // not the balls' fault
    log(`no reply: ${e.message}`);
    continue;
  }
  const last = provider.lastCall();
  let kept = 0;
  for (const r of parseReply(out, job.balls, job.roster)) {
    if (!r.problem) {
      seed.scripts[job.script.id].lines[r.ball.idx] = r.text;
      seed.scripts[job.script.id].models[r.ball.idx] = last.model;
      kept++;
    } else {
      const k = r.problem.split(' ').slice(0, 2).join(' ');
      rejected[k] = (rejected[k] || 0) + 1;
    }
  }
  save();
  log(`${last.model}: ${job.script.id} balls ${job.balls[0].label}-${job.balls.at(-1).label}: ${kept}/${job.balls.length} kept, tokens ${last.usage?.total_tokens ?? '?'}, total ${count()}/${total}${last.remaining != null ? `, groq requests left ${last.remaining}` : ''}`);
  // stay under tokens-per-minute limits (Groq free: 8,000/min)
  await sleep(Math.ceil(((last.usage?.total_tokens || 6000) / 7500) * 60000));
}
save();
const done = count();
log(`finished: ${done}/${total} balls have real AI lines (${total - done} use template lines), ${requests} requests this run, rejected by the validator: ${JSON.stringify(rejected)}`);
if (done < total) log('Run again later (e.g. tomorrow) to fill the rest: progress is saved in server/ai/commentary-seed.json');
