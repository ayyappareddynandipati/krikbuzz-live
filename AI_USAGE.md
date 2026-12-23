# AI usage

I built this project with Claude as my AI development partner. Claude helped with planning, code, tests, reviews and documentation. I set up the accounts and deployment, ran and tested the app, read the production logs, and made every commit and push.

**What is not finished (23 Dec 2026):** I have not yet read every file line by line. I am still studying the code.

## What AI did and how it was checked

| Area | What AI did | How the result was checked |
|---|---|---|
| Planning and review | Claude helped plan the design and review the app and the live site | Against the brief ([REQUIREMENTS.md](REQUIREMENTS.md)) and with tests on the live link. Bugs and fixes are in [BUILD_LOG.md](BUILD_LOG.md) |
| Code and tests | Claude wrote most of the code, tests and documentation | Lint, unit, integration and API contract tests, a 50-client load test and browser checks. Claude ran most of these; results are in BUILD_LOG.md |
| Commentary (Groq, Gemini and Claude) | Wrote one line for each of the 1,112 prepared balls, before the match and not live: Claude 438, Gemini 368, Groq models 306. Groq or Gemini also writes one summary sentence per innings | Code checks each line against its ball: names, numbers, runs, wickets and repeated wording. Lines that fail are not used. For summary sentences, only the numbers are checked, against facts worked out by code |
| Ask the match | Only when simple rules can't read a question, Groq or Gemini picks its type from a fixed list | Code validates the choice, works out the answer from the saved balls and writes it. Small live sample: 9 of 10 correct; the missed question is now answered by rules |
| Chat moderation | After a local word filter, Groq or Gemini decides if a message is abusive | Tests with normal and abusive messages in English and Indian languages. Small live sample: 6 of 6 correct. If AI fails, the word filter decides |

Groq is tried first, then Gemini. The app also works with AI turned off, using local rules and templates.
The prompts are in `server/ai/commentary.js`, `server/ai/summary.js`, `server/ai/ask.js` and `server/chat/moderation.js`.

## Where AI is not trusted

- It never calculates a score or statistic. The scoring engine does.
- It never writes numbers in Ask answers. Code does.
- It never decides prediction points. Fixed rules in code do.
