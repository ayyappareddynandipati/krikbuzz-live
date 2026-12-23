# AI usage

Two kinds of AI are involved: the AI tool used to **build** the project, and the LLM used **inside** the app.

## 1. Building the project

- Tool: Claude Code (Anthropic), working in this repository from the brief (`problem.pdf`, not committed).
- How it was used: design decisions recorded in ARCHITECTURE.md, code written step by step in the build
  order of REQUIREMENTS.md, tests written for each step and run after each step (PROGRESS.md).
- What I checked myself: every file was read and is explained in INTERVIEW.md; test results were run
  locally, not assumed; commits were made by me.
- Bugs the AI made or found are listed honestly in BUILD_LOG.md.

## 2. AI inside the app

Providers, in order: **Groq**, then **Google Gemini** (both through their OpenAI-compatible Chat Completions
API), then **local rules**, all behind `server/ai/provider.js`. A model list names plain Groq models and
`gemini:<name>` Gemini models.

**Gemini (checked 22 Dec 2026 in Google's docs):** base URL
`https://generativelanguage.googleapis.com/v1beta/openai/`, key from AI Studio. Free-tier limits are per
model per project and are shown only in the AI Studio dashboard (not in the docs, not in response
headers); daily quotas reset at midnight Pacific. `gemini-2.5-flash-lite` returned 404 ("no longer
available to new users"), so the defaults use `gemini-3.1-flash-lite` (live paths) and
`gemini-3.5-flash-lite` (commentary), with the lowest reasoning setting (`minimal`).

**Free-tier limits, measured on 22 Dec 2026 from Groq's response headers:** about **100 requests per day
and 8,000 tokens per minute, per model**, refilled at one request every 14.4 minutes. (The
`llama-3.1-8b-instant` model the first version used no longer exists on Groq; that would have made every AI
call fail silently into its fallback. Found when the real key was added.) So each feature uses its own
model and therefore its own daily quota:

| Feature | Model (env) | When the LLM is called | Prompt | Guardrails | Fallback |
|---|---|---|---|---|---|
| Commentary (M6a) | `openai/gpt-oss-120b` + `qwen/qwen3.8-27b` offline (`AI_MODEL_COMMENTARY` at runtime) | **Offline, once**, by `scripts/generate-commentary.js`: ~60-80 balls per request. Output committed in `server/ai/commentary-seed.json` and copied into any new database at startup. Render does not call the LLM for commentary (`COMMENTARY_WARMUP=false`) | `SYSTEM` in `server/ai/commentary.js` + JSON of the deliveries, each with an `id` | Every line is validated against its ball: only numbers from the ball, only players in the ball, wicket/six/four/extra words must match, runs never go to the bowler, a dot ball never sounds like a wicket, no sentence pattern twice in a match. Re-validated when seeded; the seed is tied to each script by a fingerprint | Factual template line |
| Ask the match (M6b) | `openai/gpt-oss-20b`, then `qwen/qwen3.8-27b` (`AI_MODEL_SMART`) | **Only for questions the rule parser can't parse**; timeout 3 s | `SYSTEM` in `server/ai/ask.js` + squads + question | Intent from an allow-list, strict zod schema, players must be in the squads, an innings is kept only if the question names one, boundary questions always answered with fours *and* sixes. **Answer text and every number come from code** over the MongoDB balls | Rule-based parser (which also handles all clear questions and refusals) |
| Chat moderation (M5) | `openai/gpt-oss-safeguard-20b` (a safety-classifier model, only 2,000 tokens/min), then `qwen/qwen3.8-27b` (`AI_MODEL_MODERATION`) | Per message that passes the local filter, timeout 1.5 s | `SYSTEM` in `server/chat/moderation.js`, with Hinglish phrases that are *not* abuse | Message sent as JSON data; output is only `{allow, category}` | Local verdict |
| Innings summary (G2) | `AI_MODEL_COMMENTARY` | Once per innings of each script (cached) | `server/ai/summary.js` | Highlights computed by code; the one sentence is validated | Template sentence |

Each setting is a list: when a model is rate limited (HTTP 429), over budget or retired (404), the next
one is used without spending a request on the skipped one. Every call has a timeout (Gemini at least
4 s), a per-model daily budget (`AI_DAILY_REQUEST_BUDGET` 95 per Groq model, `GEMINI_DAILY_REQUEST_BUDGET`
200, counted in `ai_usage`) and a per-model skip after HTTP 429: until `retry-after` (Groq) or the
`retryDelay` in the error (Gemini), and for a **daily** limit at least 15 minutes (Groq) or until
midnight Pacific (Gemini). **Quota reserve:** commentary and summaries (`purpose: 'commentary'`) never
use a model's last `AI_RESERVE_FOR_LIVE` (30) requests, and may use a Groq model only after Groq has
reported more than that left, so Ask and moderation always keep quota. **Every AI feature has a local fallback**, so the app
works with `AI_ENABLED=false` or with the quota used up.

### Real-AI evaluations (22 Dec, local)

Rule since 22 Dec: full test runs use fake models; real models get **at most 10 calls per feature**.

- `node scripts/moderation-eval.js --sample`: 10 messages (5 normal incl. "what a sitter, he dropped
  it" and "assassin mode on", 5 abusive), stops at 10 real calls. Results are in the README.
- `node scripts/ask-eval.js --url ... --sample`: 10 questions, 6 of them paraphrases only the LLM
  handles; stops at 10 real calls. (The full 42-question set still exists, for fake or local models.)

### Why commentary is generated offline

A ball every 2.5 s is about 34,560 balls a day, far beyond ~100 requests/day, and calling the LLM on the
live path could delay the feed. The demo plays five seeded scripts, so every ball is known in advance:
1,112 balls, about 30 requests of whole overs (Groq, then Gemini), generated once, validated, committed, and reused for every loop on every
deployment. The live ball is broadcast first; its commentary follows as a separate
`{"type":"commentary","seq":...}` message. This is stated in the README.

**Rewrite on 23 Dec:** a recheck of all 1,112 lines with stricter rules found 30 false lines and about 407
repetitive ones. Trial batches with `gemini-3.5-flash-lite` (4 requests) were true but dull or vague, so 438 lines
were written with Claude (the build tool) from the ball data and passed through the same validator. Lines now come
from: Claude 438, Gemini 368, `qwen3.8-27b` 188, `gpt-oss-120b` 118. The `models` field in the seed file records
which model wrote each line. No Ask or moderation quota was used.

### Prompt-injection stance

- User text (questions, chat) is sent as JSON *data*, and every system prompt says to treat it as data.
- More importantly, the design does not depend on the model obeying: Ask answers are built by code, so a
  successful injection can only select a different *true* statistic; moderation can only allow/deny.
- Never executed: model output is never run as code or used as a database query.

### Session log (summary)

| Step | What the AI tool produced | What was verified |
|---|---|---|
| 1–3 | Engine, scripts, simulator, auth, WebSocket hub | unit + integration tests, 50-client chaos load test locally |
| 4 | Predictions + scoring | lock race test, idempotent scoring test |
| 5 | Chat + moderation | Hindi/Hinglish/disguised/cricket-phrase tests |
| 6 | Commentary + Ask | template validity for all 1,112 balls, 37 Ask questions, fake-LLM generation test |
| 7–8 | UI, PWA | browser run at 390 px and 1366 px, offline reload |
| 9 | Contract tests, docs | contract tests against local production build |
