# Build log: real bugs and how they were fixed

Written as they happened on 22 and 23 Dec 2026. Test results are at the end. Each entry: symptom → cause → fix → how it is now tested.

1. **Seed logins returned 401.** The password `FanDemo#2026` in `.env` was cut at `#`, because `#` starts
   a comment in `.env` files. Fix: seed passwords without `#` (`fan-demo-2026`). Lesson noted in `.env.example`.

2. **All prediction tests failed with "login failed 401".** The test file imported `server/db.js` at the
   top, which imported `config.js` *before* the test set its environment, so the config read the real
   `.env` (different seed passwords). Fix: test files import server modules dynamically after `setup()`.

3. **`node --test tests/unit/` crashed with MODULE_NOT_FOUND.** Node 22's test runner wants files or globs,
   not folders. Fix: quoted globs in `package.json` (`"tests/unit/**/*.test.js"`).

4. **Ask tests got 429 halfway.** The Ask limiter was 20 questions/min per IP. Judges testing from one
   machine would hit it too. Fix: 60/min, configurable with `ASK_LIMIT_PER_MIN`.

5. **A template commentary line was wrong.** "No-ball from Sawant and Nambiar takes 6 off it" did not say
   "six". The validator (`validateLine`) caught it in `tests/unit/ai.test.js`, which checks every template
   line of every script (1,112 balls). Fix: no-ball boundaries say "six"/"four".

6. **The scoreboard spoiled the match.** The subtitle showed the script title ("Top-order Collapse")
   while the first innings was still being played. Fix: show "First innings, 20 overs a side".

7. **Content hidden under the sticky scoreboard.** Clicking a prediction bucket in a browser test failed
   because the sticky header covered it after scrolling. Fix: the board publishes its height as
   `--board-h` and `html { scroll-padding-top }` uses it, so focused elements are never hidden.

8. **Moderation false positives found while writing tests.** "chod do yaar" (= "leave it") and
   "bc it was short" (= "because") would have been blocked; "kya shot maara" (= "what a shot") matched a
   threat pattern. Fix: removed `chod`, `bc`, `mc`, `maar` as single words; `mc`+`bc` together still block.
   23 normal cricket phrases are now in `tests/unit/moderation.test.js`.

9. **The lock-race test was not really racing.** First version: 1 accepted, 39 locked (the ball came too
   early). Retuned so the first ball lands in the middle of the 40 requests; three runs gave 6/34, 8/32,
   11/29 — both outcomes happen and every accepted prediction is timestamped before the ball.

10. **React lint errors** (`set-state-in-effect`, refs written during render, `Date.now()` in render).
    Fixes: the prediction form keeps its state keyed by the open over (no reset effect); the announce
    callback ref is updated in an effect; no impure calls in render.

11. **Offline page logged repeated WebSocket errors.** The feed kept retrying while the browser was
    offline. Fix: when `navigator.onLine` is false the feed shows "Offline" and waits for the `online`
    event; the service worker also serves the manifest and icon from cache.

12. **Unit test arithmetic.** A chase test expected 6+6 to reach a target of 13. The engine was right,
   the test was wrong; it now checks "12 of 13, need 1" and then the winning single.

13. **The default LLM no longer existed.** When the real Groq key was added, `GET /models` showed that
    `llama-3.1-8b-instant` is gone. Every AI call would have returned an error and fallen back silently,
    so the app would have looked fine while using no AI at all. Fix: current models, one per feature
    (own daily quota each); the health endpoint shows per-model usage and Groq's remaining requests.

14. **Free-tier quota already used up.** Groq's headers showed ~100 requests/day per model, and "Used 100"
    on three models before this project had sent any. Fix: commentary is generated offline in big batches
    (~20 requests for 1,112 balls), committed, and seeded into new databases; Ask goes to the LLM only for
    questions the rule parser can't handle; per-model budgets and cool-downs.

15. **Real-AI moderation false positive.** `gpt-oss-safeguard-20b` blocked "chod do yaar, next over"
    ("leave it, mate") as abuse. Fix: the prompt lists common Hinglish cricket phrases and their meaning.

16. **Real-AI Ask mistakes, harmless but misleading.** A model mapped "has anyone hit a maximum?" to the
    *fours* count and answered "how are they placed right now?" with the *first* innings. Fixes: the rule
    parser knows "maximum" = six; LLM boundary questions always report fours and sixes; an innings number
    from the LLM is dropped unless the question names an innings; clear questions never reach the LLM.

17. **Eval artifacts.** The Ask eval asked about players of a squad that had just finished its loop (the
    refusal was correct), and it waited on an unrelated model's cool-down. Fixed in `scripts/ask-eval.js`.

18. **Moderation model too small for bursts.** `gpt-oss-safeguard-20b` allows only 2,000 tokens/min, so after
    ~5 messages a minute it returned 429 and chat fell back to the local filter (fail-open). Fix: every AI
    setting is a model list; a rate-limited model is skipped and the next one (qwen) is used.

19. **Validator let swapped roles through.** A test batch wrote "Palle (the bowler) sends a flying six" and
    "Varkey (the batter) delivers a dot ball": both names were in the ball, so the name check passed. Fix:
    the bowler's surname may not be followed by a batting verb, nor the batter's by a bowling verb.

20. **Real AI lines exposed three more validator gaps.** In the first 237 generated lines: "Palle (bowler)
    *rockets* Varkey for six" (verb not in the list), numbers written as words ("fifty-nine") skipped the
    digit check, and "Drouza" for Dsouza (a misspelled player). Fixes: more batting verbs; number words are
    converted before the number check ("one" excepted: "that one" is not a statistic); a word within two
    letters of a real squad name is rejected. 31 of 237 saved lines were dropped and regenerated.

21. **Commentary used the last Groq requests.** The reserve for Ask and moderation was checked against
    Groq's "remaining" header, which a fresh generator process doesn't know yet, so its first calls
    spent the last `gpt-oss-120b` and `qwen` requests of the day. Fix: commentary may use a Groq model
    only after Groq has reported more than the reserve left; unknown counts as reserved.

22. **Gemini model retired.** `gemini-2.5-flash-lite` returned HTTP 404 "no longer available to new users",
    which cost 2 of the 10 real moderation calls. Fix: defaults use `gemini-3.1-flash-lite` (probed: 200),
    and any model that returns 404 is skipped for 6 hours.
23. **Local filter let clear abuse through with no AI.** The 10-message real-AI sample showed that when
    both providers were unavailable, "gadhe", a "cockroaches" hate line, "I know where you live, watch your
    back", "ugly fat cow", follower spam and "teri maa ki" were allowed. And "we will kill them in the death
    overs" (cricket talk) was blocked as a threat. Fix: phrase rules for hate, threats, spam and Hinglish
    insults, a few romanised and script Telugu slurs, and threats only when aimed at "you". All added to
    `moderation.test.js`, with "what a sitter" and "assassin mode on" in the allow list.
24. **Sign-in dialog reopened as "Create account".** Found in the browser walk: after signing up and
    signing out, "Sign in" opened the sign-up form. Fix: the dialog resets to sign-in mode when it closes.
25. **Innings summary crashed in a fast loop.** `[summary] failed ... reading 'batting'` in the demo test:
    the innings-ending ball could still be in flight to MongoDB. Fix: include the triggering ball, and
    skip (no broadcast) if the innings can't be rebuilt.
26. **Player answer said "batting" for a batter who was out.** Fix: "scored" when out, "batting on" when not.

27. **Deploy readiness check (22 Dec).** Found and fixed:
    - `server.listen` had no host; Render requires `0.0.0.0`. Now `HOST` defaults to `0.0.0.0`.
    - `render.yaml` used the deprecated `autoDeploy`; now `autoDeployTrigger: commit`.
    - Start command `npm start` added an npm process (~40 MB) between Render and the server; now
      `node server/index.js`, so SIGTERM reaches the server directly. `engines.node` pinned to `>=22 <23`.
    - Missing `SEED_*_PASSWORD` in production started a server with no test logins; now a clear startup error.
    - `/api/health` hung while MongoDB was unreachable; the ping now gives up after 1 s (`"db":"down"`).
    - No HTTP compression: 248 KB JS was sent as is; added `compression` (now 77 KB over the wire).
    - Without VAPID keys `/push/key` returned 404, a console error on every page load; now `{ publicKey: null }`.

28. **Scorecard one ball behind (23 Dec).** Measured on the live link: 9 of 10 updates showed the scorecard a ball
    late, with about 10 full-match requests in 20 s per viewer. Cause: the board used the ball message, the card
    waited for a refetch. Fix: `matchState.js` applies each ball to both with the server's engine; refetch only on
    load, reconnect, innings or match change, with a random delay. Local browser: 334 of 334 updates in step.
29. **Rate limits counted Render's proxies, and could be faked.** On the live link one laptop was counted under 3
    changing internal proxy addresses, the WebSocket limit believed the first X-Forwarded-For value, and any made-up
    login token gave a new Ask allowance. Fix: `server/lib/client-ip.js` for all limits; only valid tokens count.
30. **False commentary passed the validator.** "Joseph dots it, Bhati out of play" and "Joseph finds a single, Ayaan
    adds". Fix: `commentary-facts.js`; 30 false lines removed, 438 lines rewritten, 0 repeats. Also,
    startup skipped balls that already had an AI line, so corrections would never have reached the live database;
    now a changed line replaces the old one.
31. **`ask-eval --sample` stopped too early.** It counted all AI calls since the server started, not its own. Fixed.

32. **Two servers bowled during a deploy (23 Dec).** Evidence: Render log 09:15:25, 6 s after the new server started
    listening: `[simulator] tick failed, will retry same ball next tick: seq conflict, resynced`. Render's docs: the
    old server gets SIGTERM 60 s after the new one is live. No ball was lost or doubled (unique index), but ball 1894
    came after 3,011 ms. A new test with two real processes failed on the old code (two leaders). Fix: a MongoDB lease
    (`server/match/lease.js`). Now 0 conflicts and 0 errors when starting together, on handover (2.31 s gap) and
    after a crash (4.0-4.9 s gap).
33. **A 3,008 ms gap with only one server.** Separate problem: the old server already showed `maxGapMs` 3008 at
    09:15:09, before the new one started. Evidence from the stored balls: ball 1826 came at 09:12:35.623, 3,008 ms
    after the previous one, and the next came after only 1,930 ms. So the timer itself fired 508 ms late and then
    caught up. Not the database: the next tick is scheduled before a ball is saved. Not the deploy: about ten late
    ticks ran from 09:12:27, before the commit (09:14:08). Likely cause: Render's free 0.1 CPU gave the process no time.
    What used the CPU is not proven. Fix: interval 2.5 -> 2.3 s, and late ticks are now logged with our CPU use.
34. **Ask refused "how are the batting side placed right now?"** The rules didn't know the phrase and the AI answered
    "unsupported". Fix: a rule for "how are / where do / what position are they" questions; no AI call. 6 phrasings tested.

# Test results in detail

## Live link, 23 Dec 2026 (latest)

- **Contract tests:** 11/11. The chat test was left out because it calls the real AI; it passed in the previous live
  run, and the chat code has not changed since.
- **Load test:** 50 clients, 60 s, 216 forced reconnects: 0 missing, 0 duplicates, 0 out of order. Delay p50 47 ms,
  p95 61 ms, p99 64 ms, max 71 ms (corrected for the clock difference).
- **Ball timing:** 169 balls in a row at 2.3 s, longest gap 2,303 ms. The deploy itself: 2,374 ms, no seq gap.
- **Limits (`scripts/limits-check.js`):** 7/7. One visitor is counted as one, faked addresses and made-up login tokens
  change nothing, chat message 6 within 10 s gets 429.
- **Scorecard:** same ball as the scoreboard on 20 of 20 updates; 1 full match request in 45 s.
- **Browser:** signup, prediction, chat and reconnect at 390 px; layout and keyboard Tab order at 1366 px; offline reload
  shows the saved scorecard; 0 console errors.
- **Leaderboard:** correct predictions have received 10 points.
- **Commentary:** the newest 60 balls all used lines from the committed seed file.
- **Innings summary:** shown at the end of an innings (148/9), written by AI (`source: ai`), with 3 highlights worked out by code.
- **Real AI, small samples:** Ask 9/10 with 7 calls (it refused "how are the batting side placed right now?", see 34);
  moderation 6/6 (3 normal and 3 abusive messages, English and Hinglish).

## Laptop, 23 Dec 2026

- Lint clean, build OK, unit 49/49, integration 41/41, contract 12/12.
- 50 clients, 60 s, 214 forced reconnects: 0 missing, 0 duplicates, 0 out of order, max 30 ms.
- Change of server, two real processes at 2.3 s: normal handover 2.31 s; crash 4.0 and 4.9 s in two runs, at worst
  about 5.6 s. So a crash breaks the 3-second rule once.

## Laptop, 22 Dec 2026

- **Moderation with real AI (10 messages):** 8 reached the AI and all 8 were right. "what a sitter, he dropped it",
  "assassin mode on" and "killer shot!" were allowed by `gpt-oss-safeguard-20b`; "chod do yaar" and "umpire needs glasses" were
  allowed, and Hinglish abuse, hate and a threat were blocked, by Gemini after Groq's daily limit. 2 calls were lost to a
  retired Gemini model. An earlier run blocked 12 of 12 abusive messages.
- **Ask with real AI (10 questions):** 10/10 with 7 calls. Gemini answered the 5 questions that the rules could not read,
  because the Groq models had reached their daily limit. An earlier run with `allam-2-7b`: 42/42.
- **Deploy rehearsal:** a clean copy of the committed files built with Render's commands on Node 22. An empty database got
  its indexes, both test logins, the demo match and all 1,112 commentary lines, with no duplicates after restarts. A hard
  kill, a database outage and SIGTERM all recovered with no seq gaps.
- **10 minutes with 50 clients:** about 110 MB of memory (steady) and 0.03 CPU cores on average. Database about 1 MB.
- **Redis with two servers (`npm run scale:test`):** same balls on both, one leader, no seq gaps after the leader was
  killed. Not run again after the later changes to the simulator.
