# Krikbuzz Live

[![CI](https://github.com/ayyappareddynandipati/krikbuzz-live/actions/workflows/ci.yml/badge.svg)](https://github.com/ayyappareddynandipati/krikbuzz-live/actions/workflows/ci.yml)

A live cricket match centre for fans. A demo T20 match plays all day, one ball about every 2.3 seconds.
Fans watch the score change, predict the next over, chat, and ask questions about the match. If your
phone loses signal, you get every missed ball back in order.

**Live link:** https://krikbuzz-live-qx1d.onrender.com (no login needed to watch)

## Screenshots

<p>
  <img src="docs/screenshots/desktop.png" width="70%" alt="Krikbuzz Live on desktop: score, ball by ball feed, predictions and fan chat"/>
  <img src="docs/screenshots/phone.png" width="24%" alt="Krikbuzz Live on a phone"/>
</p>

## Test logins

| Role | Email | Password | Can do |
|---|---|---|---|
| fan | `fan@krikbuzz.test` | `fan-demo-2026` | predict, chat, ask |
| admin | `admin@krikbuzz.test` | `admin-demo-2026` | everything a fan can, and move the demo match forward (max 12 balls per call) |

These are public test accounts. Anyone can sign up as a fan; signup never creates an admin.

## Features

**Working live** = it passed on the live link. **Tested locally** = it passed only on my laptop.

| Feature | Status |
|---|---|
| Sign up, log in, fan and admin roles | Working live |
| Live ball-by-ball feed, scoreboard, full scorecard | Working live |
| Every ball reaches 50 fans in under 1 second; missed balls come back after a disconnect | Working live |
| Predict the next over's runs, locked at its first ball, points and live leaderboard | Working live |
| Fan chat with a limit (5 messages in 10 seconds) and AI moderation | Working live |
| AI commentary line for every ball | Working live |
| Ask the match (typed questions) | Working live |
| Phone and desktop layout, keyboard use | Working live |
| Screen reader labels | Tested locally |
| Bonus: scorecard still opens when you are offline | Working live |
| Good to have: AI innings summary with 3 highlights | Working live |
| Bonus: ask by voice | Working live (tested on an Android phone) |
| Bonus: push notification for wickets | Working live (tested on an Android phone) |
| Good to have: two servers sharing one match through Redis | Tested locally; not used on the live link |

## How it works

1. One Node.js server gives the web page, the API and the WebSocket. Data is in MongoDB.
2. A simulator plays 5 prepared matches in a mixed order, for ever. Each ball gets a number (`seq`) that only goes up.
3. Every ball is **saved first, then sent** to all fans. Nothing waits for AI.
4. A fan who reconnects sends the last `seq` they saw. The server sends the missed balls first, then the live ones.
   While the WebSocket is down, the page asks for new balls over the API every 2.5 seconds, so the score keeps moving.
5. If two servers overlap during a deploy, only one bowls. A small lock in MongoDB decides which.

Built with Node 22, Express 5, `ws`, MongoDB, React 19 and Vite. More detail: [ARCHITECTURE.md](ARCHITECTURE.md).

## How AI is used

- **Commentary is written before the match, not live.** A ball every 2.3 seconds is far more than free AI limits
  allow. The 5 matches are prepared, so all 1,112 balls already have one AI-written line, checked by code against
  the ball (names, runs, wickets). Four AI models wrote them; 438 lines were written by Claude, the tool I used to
  build the app.
- **Ask the match never lets AI write numbers.** Simple rules read the question first. Only if they can't, AI picks
  what is being asked from a fixed list. Code then works out the answer from the saved balls. It refuses predictions
  and questions outside this match.
- **Chat moderation:** a local word filter first, then AI. Abuse is blocked with 422 before anyone sees it.
- **Innings summary:** code picks the 3 highlights; AI writes one sentence from them, and code checks its numbers.
- **If AI is down or out of quota,** each feature uses a local backup. AI order: Groq, then Google Gemini, then local rules.
- **The app itself was built with an AI coding tool (Claude Code).** The full, honest list is in [AI_USAGE.md](AI_USAGE.md).

## Run it on your computer

You need Node 22.

```bash
npm install
cp .env.example .env          # then fill in the values below
npm run mongo:local           # terminal 1: local MongoDB on port 27018
npm run build && npm start    # terminal 2: open http://localhost:3000
```

| Variable | Needed? | What it is |
|---|---|---|
| `MONGODB_URI` | yes | `mongodb://127.0.0.1:27018/` for the local database, or your Atlas address |
| `JWT_SECRET` | yes | 32 or more random characters |
| `SEED_FAN_PASSWORD`, `SEED_ADMIN_PASSWORD` | for the test logins | passwords of the two accounts above |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | no | AI keys. Without them the local backups are used |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | no | wicket notifications (`npx web-push generate-vapid-keys`) |
| `REDIS_URL` | no | only for running more than one server |

All other settings and their defaults are in [.env.example](.env.example).

## Tests

```bash
npm run lint
npm test                 # unit and integration tests, no internet or AI needed
npm run test:contract    # API tests on a local server
```

Against the live link:

```bash
BASE_URL=https://krikbuzz-live-qx1d.onrender.com ADMIN_EMAIL=admin@krikbuzz.test ADMIN_PASSWORD=admin-demo-2026 npm run test:contract
npm run load -- --url https://krikbuzz-live-qx1d.onrender.com --clients 50 --seconds 60 --chaos
node scripts/limits-check.js --url https://krikbuzz-live-qx1d.onrender.com
```

On a live link, the contract tests skip the two tests that post a prediction and chat messages, because real fans
would see them. Set `ALLOW_LIVE_WRITES=1` to run them too.

Latest results on the live link (23 Dec 2026, unless a date is shown):

| Check | Result |
|---|---|
| API contract tests | 11 of 11 passed. The 12th (chat) was left out because it uses real AI; it passed in the live run before |
| 50 fans for 60 seconds, 216 forced disconnects | 0 balls missing, 0 doubled, 0 out of order; slowest ball 71 ms |
| Same test again on 25 Dec from a cloud machine: 50 fans, 40 seconds, 142 forced disconnects | 0 balls missing, 0 doubled, 0 out of order; slowest ball 158 ms (clock error up to 117 ms) |
| Time between balls | longest 2.3 seconds (169 balls in a row) |
| Rate limits and faked addresses | 7 of 7 passed |
| Real AI, small samples | Ask 9 of 10, moderation 6 of 6. The missed question is now answered by rules, without AI |

On my laptop: 56 unit, 41 integration and 12 contract tests pass. More numbers are at the end of [BUILD_LOG.md](BUILD_LOG.md).

## API

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/api/health` | | `{ "status": "ok", ... }` |
| POST | `/api/auth/signup` | `{email, password, name}` | `201 { token, user }` |
| POST | `/api/auth/login` | `{email, password}` | `{ token, user }` |
| GET | `/api/matches` | | `{ matches: [...] }` |
| GET | `/api/matches/:id/balls?since=<seq>` | | `{ balls: [...], latestSeq, oldestSeq, truncated }` |
| WS | `/ws?matchId=<id>&since=<seq>` | | `{"type":"ball","seq":n,...}`, also `commentary`, `chat`, `leaderboard`, `hello`, `live`, `gap` |
| POST | `/api/matches/:id/predictions` | `{innings, over, bucket}`; bucket is `0-5`, `6-10` or `11+` | `201`; `409` if repeated or locked |
| GET | `/api/matches/:id/leaderboard` | | `{ leaderboard: [...] }` |
| POST | `/api/matches/:id/chat` | `{text}` | `201`; `422` abuse; `429` too many |
| POST | `/api/matches/:id/ask` | `{question}` | `{ answer, ... }` |
| POST | `/api/matches/:id/simulate` | `{balls?}` | admin only, otherwise `401` or `403` |

The demo match id is `demo`. Send the token as `Authorization: Bearer <token>`.
Extra: `GET /api/matches/:id`, `GET /api/matches/:id/chat`, `GET /api/matches/:id/predictions/me`, `GET /api/auth/me`.

## Deploy (free)

1. **MongoDB Atlas:** make a free cluster in Singapore, add a database user, and allow access from `0.0.0.0/0`.
2. **Render:** New → Blueprint → choose this repo. [render.yaml](render.yaml) has the settings. Type in `MONGODB_URI`,
   `GROQ_API_KEY`, `GEMINI_API_KEY`, `SEED_FAN_PASSWORD`, `SEED_ADMIN_PASSWORD`, `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
3. **UptimeRobot:** check `/api/health` every 5 minutes, because free Render apps sleep after 15 quiet minutes.

## Known limits

- **It is a demo match, not real cricket.** Five made-up matches repeat in a mixed order.
- **A server crash causes one longer gap between balls.** With a second server ready it was 4 to 5 seconds on my
  laptop. On Render the gap lasts until the server restarts (not measured). No ball is lost.
- **Only the last 3 matches are stored,** to stay inside the free database. Older requests get `truncated: true`.
- **During a deploy (about a minute)** a new chat message may not reach every fan until they reload.
- **Free AI limits are small.** When they run out, chat uses only the word filter, and Ask understands only the
  question types covered by its rules.
- **One server** handles all fans. [ARCHITECTURE.md](ARCHITECTURE.md) explains what would change for 100,000 fans.

Other docs: [REQUIREMENTS.md](REQUIREMENTS.md) (the brief, point by point), [BUILD_LOG.md](BUILD_LOG.md) (bugs and fixes).

## License

[MIT](LICENSE)
