# Krikbuzz Live

A real-time cricket match centre with AI. A demo T20 match (`demo`) plays forever, one ball about
every 2.3 seconds. Every fan sees each ball within a second, a fan who drops off the network gets
every missed ball back in order, and the match comes with AI commentary, over-by-over predictions
with a live leaderboard, moderated fan chat and "Ask the match".

- **Live link:** https://krikbuzz-live-qx1d.onrender.com (Render, free plan)
- **Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) (diagram, data model, trade-offs), [REQUIREMENTS.md](REQUIREMENTS.md),
  [AI_USAGE.md](AI_USAGE.md), [BUILD_LOG.md](BUILD_LOG.md), [INTERVIEW.md](INTERVIEW.md)

## Test logins

| Role | Email | Password | Can do |
|---|---|---|---|
| fan | `fan@krikbuzz.test` | `fan-demo-2026` | predict, chat, ask |
| admin | `admin@krikbuzz.test` | `admin-demo-2026` | everything a fan can + `POST /api/matches/:id/simulate` |

These are public, low-risk test accounts. The admin can only fast-forward the demo (max 12 balls per
call, through the same safe write queue) or drive sandbox matches. Anyone can sign up as a fan;
signup can never create an admin. Watching needs no login.

## Feature status

Status words: **Working live** = verified on the live link; **Tested locally** = verified against
the local production build, not yet on the live link.

| Item | Status | Proof |
|---|---|---|
| M1 Auth and roles (scrypt, JWT 12 h, roles on server) | Working live | live contract tests 23 Dec + browser signup: signup ignores `role`, 401/403 |
| M2 Live feed, seq, scoreboard (legal balls only, run rate) | Working live | live contract tests; `tests/unit/engine.test.js`, `simulator.test.js` (restart) |
| M3 Realtime fan-out < 1 s, reconnect replay | Working live | live link, 23 Dec, 50 clients, 60 s: 213 forced reconnects, 0 missing/dup/out-of-order, p99 76 ms, max 197 ms (clock-corrected); `realtime.test.js` (race) |
| M4 Predictions, lock, one per over, scoring, live leaderboard | Working live | live contract tests + browser prediction; `predictions.test.js` (lock race, idempotent scoring) |
| M5 Chat, 5 per 10 s (429), AI moderation (422) | Working live, with real AI on small samples | live 23 Dec: message 6 in 10 s got 429, and a 6-message moderation sample was 6/6 correct; `chat.test.js`, `moderation.test.js` (fake model; local filter blocks clear abuse with AI off). Real AI, 22 Dec, `scripts/moderation-eval.js --sample` (10 messages): 8/8 that reached the AI correct: "what a sitter, he dropped it", "assassin mode on", "killer shot!" allowed by `gpt-oss-safeguard-20b`; "chod do yaar", "umpire needs glasses…" allowed and Hinglish abuse, hate and a threat blocked (422) by Gemini `gemini-3.1-flash-lite` after Groq's daily limit; 2 calls were lost to a retired Gemini model, now skipped. An earlier 12-message run blocked 12/12 abusive messages with `gpt-oss-safeguard-20b`. Small samples, not a benchmark |
| M6a AI commentary for every ball, never blocking | Working live | All 1,112 scripted balls have a real AI line in `server/ai/commentary-seed.json` (438 Claude, 368 Gemini `gemini-3.5-flash-lite`, 188 `qwen3.8-27b`, 118 `gpt-oss-120b`), each checked by the strict validator (names, numbers incl. number words, event, roles, who gets the runs, no repeated sentence pattern in a match) and re-checked by a unit test and again at startup. Seeded into any new database; the ball is broadcast first, commentary follows by `seq` |
| M6b Ask the match, grounded, refuses | Working live, with real AI on a small sample | live 23 Dec, `ask-eval.js --sample`: 9/10 (it refused "how are the batting side placed right now?"; the rules now answer that one without AI, tested locally); `ask.test.js` (fake model). Real AI, 22 Dec, `scripts/ask-eval.js --sample`: 10/10 correct, 7 real AI calls; the 5 paraphrases the rules can't parse were answered via Gemini `gemini-3.1-flash-lite` because Groq's `gpt-oss-20b` and `qwen` hit their daily limit and were skipped. `gpt-oss-20b` itself answered no Ask question that day. Earlier, with `allam-2-7b`, 42/42 |
| M7 Responsive UI, states, keyboard, screen reader | Working live at 390 px (signup, prediction, chat, reconnect); the rest tested locally | browser at 390 px and 1366 px |
| Bonus: PWA offline scorecard | Tested locally | offline reload in Chromium |
| Bonus: voice Ask | Tested locally (button), browser speech API | `client/src/components/Voice.jsx` |
| G2 AI innings summary with 3 highlights | Tested locally (template path; AI path with a fake model) | `commentary.test.js` G2 test: broadcast at innings end, 3 code-computed highlights |
| Bonus: wicket push notifications (Web Push, VAPID) | Tested locally (send stubbed) | `push.test.js`; button "Notify me of wickets" in Predict panel |
| G1 Redis pub/sub, 2 instances, one simulator leader | Tested locally (not used on Render: one free instance) | `npm run scale:test`: same balls on both instances, one leader, failover with no seq gaps |

## How the AI is used (honest version)

- **Commentary is generated ahead of time, not per live ball.** One ball every 2.3 s is ~37,570 balls a
  day, far above free LLM limits. The demo plays 5 seeded match scripts in random order, so each ball is
  known in advance. `scripts/generate-commentary.js` wrote one AI line per ball (about 30 requests of whole overs,
  Groq first, then Gemini). 438 false or repetitive lines were later rewritten with Claude. Each line is validated against its ball data (names, numbers, event, who gets the runs) and saved in
  `server/ai/commentary-seed.json`. The server copies that file into any new database, so Render never
  generates commentary again, and every loop reuses it. The ball is broadcast
  first; commentary follows as a separate WebSocket message linked by `seq`. Balls without a cached AI
  line get a factual template line.
- **Ask the match never lets the model write numbers.** The LLM only turns the question into a JSON
  query from an allow-list; the server computes every number from the balls stored in MongoDB.
- **Moderation:** local filter (Hindi, Hinglish, leetspeak, spaced letters, threats, links) then the LLM
  with a 1.5 s timeout (Gemini gets 4 s); on failure the local verdict stands.
- **Providers:** Groq first, then Google Gemini, then local rules. A model that returns 429 is skipped
  until its retry time (a daily limit: until it resets); a retired model (404) is skipped for 6 h.
  Commentary may never use the last 30 requests of a model: they are kept for Ask and moderation.
- Turn the LLM off with `AI_ENABLED=false`: everything still works with templates, rules and the local filter.

See [AI_USAGE.md](AI_USAGE.md) for prompts, guardrails and the build-time AI log.

## Run it locally

Requirements: Node 20+ (22 recommended).

```bash
npm install
cp .env.example .env          # then fill in the values (see below)
npm run mongo:local           # terminal 1: local MongoDB on :27018 (or use your Atlas URI)
npm run build && npm start    # terminal 2: production build on http://localhost:3000
# or for development with hot reload:
npm run dev                   # API + WebSocket on :3000
npm run dev:client            # Vite on :5173 (proxies /api and /ws)
```

### Environment (`.env.example`)

| Variable | Needed | Notes |
|---|---|---|
| `MONGODB_URI` | yes | Atlas connection string, or `mongodb://127.0.0.1:27018/` with `npm run mongo:local` |
| `JWT_SECRET` | yes | 32+ random characters |
| `GROQ_API_KEY` | no | first AI provider |
| `GEMINI_API_KEY` | no | backup AI provider (Google AI Studio). With neither key, AI features use their local fallbacks |
| `SEED_FAN_PASSWORD`, `SEED_ADMIN_PASSWORD` | yes for test logins | creates the two accounts above at startup |
| `BALL_INTERVAL_MS` (2300), `KEEP_LOOPS` (3), `OVERS_PER_INNINGS` (20) | no | simulator |
| `AI_DAILY_REQUEST_BUDGET` (95 per Groq model), `GEMINI_DAILY_REQUEST_BUDGET` (200), `AI_RESERVE_FOR_LIVE` (30), `AI_MODEL_SMART` (Ask), `AI_MODEL_MODERATION`, `AI_MODEL_COMMENTARY`, `AI_MODEL_FAST` | no | model lists in order; plain names are Groq, `gemini:<name>` is Gemini. Defaults fit the free tiers |
| `COMMENTARY_WARMUP` | no | `false` on Render: commentary comes only from the committed seed file |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | no | wicket push; generate with `npx web-push generate-vapid-keys` |
| `REDIS_URL` | no | turns on multi-instance mode (G1) |

## Tests

```bash
npm run lint
npm test                       # unit + integration (in-memory MongoDB, no network)
npm run test:contract          # contract tests on a local server
BASE_URL=https://<live> ADMIN_EMAIL=admin@krikbuzz.test ADMIN_PASSWORD=admin-demo-2026 npm run test:contract
npm run load -- --url https://<live> --clients 50 --seconds 60 --chaos
node scripts/limits-check.js --url https://<live>            # rate limits and faked IPs, no AI calls
node scripts/ask-eval.js --url https://<live> --sample      # 10 questions, at most 10 real AI calls
node scripts/moderation-eval.js --sample                   # 10 messages, at most 10 real AI calls
REDIS_URL=redis://localhost:6379 MONGODB_URI=mongodb://127.0.0.1:27018/ npm run scale:test   # G1, needs local Redis + MongoDB
```

Latest results, 23 Dec, commit `bf9e2c5`. **Live link:** contract 12/12; rate limit check 7/7; 50 clients for 60 s
with 213 forced reconnects: 0 missing, 0 duplicates, 0 out of order, delay p50 48 ms, p99 76 ms, max 197 ms
(clock-corrected). The small real-AI samples ran on the previous commit; the Ask and moderation logic has not
changed since. **Local, current code** (2.3 s interval, single-server lease, Ask fix; not on the live link until
the next deploy): lint clean, build OK, unit 49/49, integration 41/41, contract 12/12, 50 clients for 60 s with 214
forced reconnects: 0 missing, 0 duplicates, 0 out of order.

**Gap between balls when the server changes** (measured locally with two real processes at 2.3 s): normal
handover (deploy) 2.31 s, no longer than usual. Crash with a second server waiting: 4.0 and 4.9 s in two runs, at
worst about 5.6 s, so **a crash does break the 3-second rule once**. On Render only one server normally runs, so
after a crash the gap is as long as Render needs to restart it (not measured).

## API (required contract, kept exactly)

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/health` | | `{ "status": "ok", ... }` |
| POST | `/api/auth/signup` | `{email, password, name}` | `201 { token, user }` |
| POST | `/api/auth/login` | `{email, password}` | `{ token, user }` |
| GET | `/api/matches` | | `{ matches: [...] }` |
| GET | `/api/matches/:id/balls?since=<seq>` | | `{ balls: [...], latestSeq, oldestSeq, truncated }` |
| WS | `/ws?matchId=<id>&since=<seq>` | | messages `{"type":"ball","seq":n,...}`, plus `commentary`, `chat`, `leaderboard`, `hello`, `live`, `gap` |
| POST | `/api/matches/:id/predictions` | `{innings, over, bucket}` (`0-5`, `6-10`, `11+`) | `201`, `409` duplicate or locked |
| GET | `/api/matches/:id/leaderboard` | | `{ leaderboard: [...] }` |
| POST | `/api/matches/:id/chat` | `{text}` | `201`, `422` abuse, `429` rate limit |
| POST | `/api/matches/:id/ask` | `{question}` | `{ answer, ... }` |
| POST | `/api/matches/:id/simulate` | `{balls?}` | admin only (`401`/`403` otherwise) |

Extra endpoints: `GET /api/matches/:id` (snapshot + scorecard), `GET /api/matches/:id/chat`,
`GET /api/matches/:id/predictions/me`, `GET /api/auth/me`.

**Retention trade-off:** only the last 3 loops of balls are kept so the free database never fills.
If `since` is older than that, you get balls from `oldestSeq` onward and `truncated: true`.

## Deploy (Render + MongoDB Atlas, free)

1. MongoDB Atlas: free cluster on AWS **Singapore**, a database user, Network Access `0.0.0.0/0`
   (Render free has no fixed IPs).
2. Render: New → Blueprint → this repo (`render.yaml`, free plan, Singapore; build
   `npm ci --include=dev && npm run build`, start `node server/index.js`, health `/api/health`). Set
   `MONGODB_URI`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `SEED_FAN_PASSWORD`, `SEED_ADMIN_PASSWORD`,
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` in the dashboard. In production the server refuses to start,
   with a clear message, if `MONGODB_URI`, `JWT_SECRET` or the two seed passwords are missing.
3. Keep it awake until 31 Jan: Render free services sleep after 15 minutes without traffic. Add an
   UptimeRobot (free) HTTP monitor on `https://<live>/api/health` every 5 minutes with keyword `"ok"`.
   One always-on free service uses ~744 of the 750 free hours per month. When the service restarts, the
   simulator resumes from MongoDB: seq keeps increasing and the score continues.

**Deploy readiness (tested locally on 22 Dec, not on Render):** a clean copy of only the committed files
built with Render's exact commands on Node 22; an empty database got its indexes, both test logins, the
demo match and all 1,112 commentary lines, with no duplicates after restarts; hard kill, a database
outage and SIGTERM all recovered with no seq gaps; 50 clients for 10 minutes stayed at about 110 MB
private memory and about 0.03 CPU cores on average; database size about 1 MB.
