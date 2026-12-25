# Requirements (from the brief) and how each is met

Scoring: 100 core points + up to 30 bonus (capped at 100). Mandatory items count **only if they work on the live link**.

| Area | Points | Brief item | Where in code | How it is tested |
|---|---|---|---|---|
| Auth and roles | 10 | M1 signup/login, roles fan/admin on server, Bearer token | `server/auth/*` | `tests/contract/contract.test.js` (signup cannot create admin, 401/403) |
| Live feed and data model | 12 | M2 every delivery stored with seq; runs, wickets, overs (legal balls only), run rate correct to the ball | `server/match/engine.js`, `simulator.js` | `tests/unit/engine.test.js`, `tests/integration/simulator.test.js` |
| Realtime | 20 | M3 fan-out within 1 s to every fan; reconnect with last seq gets every missed ball in order before live ones. Judges: 50 clients on the live link | `server/realtime/hub.js`, `client/src/lib/feed.js` | `tests/integration/realtime.test.js` (replay race, reconnect, 200 conns), `scripts/load-test.js --chaos` |
| Predictions and leaderboard | 15 | M4 predict runs bucket of the next over; lock at over start; one per fan per over; 10 exact / 3 adjacent; live leaderboard | `server/predictions/*` | `tests/unit/predictions.test.js`, `tests/integration/predictions.test.js` (lock race, idempotent scoring) |
| Fan chat | 10 | M5 realtime chat per match, 5 msgs / 10 s rate limit, AI moderation blocks abuse with HTTP 422 | `server/chat/*` | `tests/unit/moderation.test.js`, `tests/integration/chat.test.js` |
| AI features | 18 | M6a one AI commentary line per ball, from ball data only, never blocking the feed. M6b "Ask the match" from stored data, never invents numbers, refuses what data can't answer | `server/ai/*` | `tests/unit/ai.test.js`, `tests/unit/commentary-facts.test.js`, `tests/integration/commentary.test.js`, `tests/integration/ask.test.js` (30+ questions) |
| Engineering | 15 | Contract tests, unit tests, docs, commits, UX (M7: responsive, loading/empty/error states, keyboard, screen reader) | `tests/`, `client/` | `npm test`, `npm run test:contract`, `npm run lint` |
| Bonus and good to have | +30 (bonus) | Bonus: wicket push notifications, offline PWA scorecard, voice Ask. Good to have: G1 Redis pub/sub across 2 instances, G2 AI innings summary with 3 highlights | see README feature table | see README |

## Required contract (kept exactly)

| Endpoint | Status codes |
|---|---|
| `GET /api/health` → `{ "status": "ok" }` | 200 |
| `POST /api/auth/signup {email,password,name}` → `{ token, user }` | 201, 400, 409 |
| `POST /api/auth/login {email,password}` → `{ token, user }` | 200, 400, 401 |
| `GET /api/matches` | 200 |
| `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }` (every ball after seq) | 200, 400, 404 |
| `WS /ws?matchId=<id>&since=<seq>`; every ball is JSON with `"type":"ball"` and an increasing integer `"seq"` | |
| `POST /api/matches/:id/predictions {innings, over, bucket}`, bucket `0-5` / `6-10` / `11+` | 201, 400, 401, 404, 409 (duplicate or locked) |
| `GET /api/matches/:id/leaderboard` | 200, 404 |
| `POST /api/matches/:id/chat {text}` | 201, 400, 401, 422 (abuse), 429 (rate limit) |
| `POST /api/matches/:id/ask {question}` → `{ answer }` | 200, 400 |
| `POST /api/matches/:id/simulate` (admin only) | 200, 401, 403 |

Extra response fields are allowed and used (for example `oldestSeq`, `truncated`, `openPrediction`).

## Design rules

- Demo match `demo` starts itself; a ball about every 2.3 s with drift correction, at most 3 s apart (no breaks between overs, innings, loops or deploys; a server crash is the exception, see README).
- seq +1 forever across loops and restarts; score resets each loop; loop number stored; only recent loops kept (`oldestSeq`).
- Save, then broadcast; never wait for AI.
- Connect: buffer live → replay from DB → flush buffer deduplicated.
- 200+ connections from one IP; watching needs no login.
- Predictions: next over only, server-time lock at its first ball, unique index, idempotent scoring.
- Chat: 5 / 10 s per user → 429; local filter → AI (short timeout) → local fallback; 422; never broadcast before moderation.
- Commentary: pre-generated per scripted ball (batched by over), validated, stored, reused; template fallback.
- Ask: LLM only maps question → validated JSON intent; server computes every number from MongoDB.
