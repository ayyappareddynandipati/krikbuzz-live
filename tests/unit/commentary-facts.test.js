// The commentary validator must reject lines that are fluent but false.
// Most of these sentences are real lines the AI wrote and the old validator accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLine, readSeed } from '../../server/ai/commentary.js';
import { withFacts, repeatedLines } from '../../server/ai/commentary-facts.js';
import { allScripts, getScript } from '../../server/match/scripts.js';

const balls = Object.fromEntries(allScripts(20).map((s) => [s.id.slice(0, 2), withFacts(s)]));
const roster = (id) => allScripts(20).find((s) => s.id.startsWith(id)).config.teams.flatMap((t) => t.players);
const check = (id, idx, text) => validateLine(text, balls[id][idx], roster(id));

test('a ball that is not a wicket may not hint at a wicket', () => {
  assert.match(check('s2', 12, 'Joseph dots it, Bhati out of play.'), /invented wicket/);
  assert.match(check('s2', 12, 'Joseph strikes, Bhati has no answer to that dot ball.'), /invented wicket/);
  assert.match(check('s2', 12, 'Joseph breaks through, a dot ball to Bhati.'), /invented wicket/);
  assert.match(check('s2', 12, 'Bhati bowled by Joseph, no run.'), /invented wicket/);
  assert.equal(check('s2', 12, 'Joseph gives nothing away and Bhati plays out a dot ball.'), null);
});

test('runs belong to the batter, never to the bowler (first name or surname)', () => {
  assert.match(check('s2', 13, 'Joseph finds a single, Ayaan adds, Falcons seven for one.'), /bowler scoring/);
  assert.match(check('s2', 1, 'Warrier finds a gap, Devraj scores two, Falcons now two for none.'), /bowler scoring/);
  assert.match(check('s2', 13, 'Basil picks up one run, Falcons seven for one.'), /bowler scoring/);
  assert.match(check('s2', 13, 'A quick single for Joseph, Falcons seven for one.'), /bowler scoring/);
  assert.equal(check('s2', 13, 'Bhati takes a single off Joseph, Falcons seven for one.'), null);
  assert.equal(check('s2', 13, 'Joseph runs in and Bhati pushes a single.'), null);
});

test('runs in the line must be the runs of the ball', () => {
  assert.match(check('s1', 192, 'Aryan Chary plays a safe single, keeping the chase alive against Aditya Kudva.'), /runs/);
  assert.match(check('s2', 13, 'Bhati takes two runs off Joseph.'), /runs/);
  assert.match(check('s2', 13, 'Bhati nudges it, dot ball.'), /runs/);
  assert.match(check('s5', 165, 'One bye as Rohan Dsouza takes a quick single.'), /runs/);
  assert.match(check('s1', 114, 'Wide! Rane picks up one extra run. Score becomes 162 for seven.'), /extra/);
});

test('the batter named must be the one facing', () => {
  assert.match(check('s5', 75, 'Yash Gawde dots Abhinav Menon, keeping pressure on Malabar Monsoons.'), /non-striker/);
});

test('claims about the situation must be true', () => {
  assert.match(check('s2', 148, 'Joel Thomas gets off the mark with a single against the bowling of Anirudh Meena.'), /off the mark/);
  assert.match(check('s1', 160, 'Sai Kiran Goud comes in, and immediately faces a dot ball. No run.'), /new batter/);
  assert.match(check('s3', 77, 'Ashwin Kannan gets 1 bye off Vivek Chaturvedi to finish the innings.'), /innings/);
  assert.match(check('s3', 78, 'Rajat Upadhyay comes into the attack, and Ashwin Kannan takes a single.'), /attack/);
  assert.match(check('s5', 97, 'Again two runs for Abhinav Menon, chasing hard.'), /chase/);
  assert.match(check('s5', 88, 'Akash Nambiar crosses the century mark with a quick single.'), /invented detail/);
  assert.match(check('s5', 19, 'Sreeram Pillai caught at slip by Rohan Dsouza, Monsoons 30 for one.'), /invented detail/);
  assert.match(check('s5', 169, 'Single run, Kabir Naik keeps the strike.'), /strike/);
  assert.match(check('s3', 1, 'Pankaj Dwivedi ends the over with a dot ball to Karthik Sundaram.'), /over/);
  assert.equal(check('s3', 5, 'Pankaj Dwivedi ends the over with a dot ball to Karthik Sundaram.'), null);
  assert.equal(check('s3', 4, 'Pradeep Arumugam gets off the mark with a single off Pankaj Dwivedi.'), null);
});

test('every one of the 1,112 committed lines is true for its ball and none is over-used', () => {
  const seed = readSeed();
  const wrong = [];
  let lines = 0;
  for (const s of allScripts(20)) {
    const r = s.config.teams.flatMap((t) => t.players);
    const saved = seed.scripts[s.id].lines;
    for (const b of withFacts(s)) {
      const problem = validateLine(saved[b.idx], b, r);
      if (problem) wrong.push(`${s.id}#${b.idx} ${problem}: ${saved[b.idx]}`);
      else lines++;
    }
    for (const i of repeatedLines(withFacts(s), saved)) wrong.push(`${s.id}#${i} repeated: ${saved[i]}`);
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} bad lines`);
  assert.equal(lines, 1112);
  assert.ok(getScript('s1-run-fest'));
});
