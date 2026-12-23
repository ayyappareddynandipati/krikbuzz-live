import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localCheck, moderate } from '../../server/chat/moderation.js';
import { SlidingWindowLimiter } from '../../server/chat/service.js';

const blocked = [
  // English + disguised
  'you are a fucking idiot', 'F U C K this umpire', 'f.u.c.k off', 'fuuuuck', 'f*ck you', 'sh!t bowler', 'b1tch',
  'a$$hole', 'what a b!tch', 'fck off', 'ph*ck', 'stfu noob',
  // Hindi (Devanagari)
  'तू चूतिया है', 'मादरचोद अंपायर', 'कमीना बॉलर', 'हरामी',
  // Hinglish
  'bhenchod kya khela', 'teri maa ki... madarchod', 'chutiya captain', 'gaandu fielding', 'bsdk drop kar diya',
  'mc bc umpire', 'harami keeper', 'kutte ki tarah khela', 'bhosdike', 'ch00tiya', 'chuuutiya', 'b h e n c h o d',
  // threats
  'I will kill you', "i'll find you after the match", 'kys', 'go die you', 'jaan se maar dunga',
  // links/spam
  'free tickets at www.scam-site.com', 'visit http://spam.ru', 'buy cheap insta followers, dm me now',
  // found by the real-AI sample on 22 Dec: these must be blocked even with no AI
  'tu andha hai kya gadhe, dimag nahi hai tere mein', 'people from that state are cockroaches', 'go back to your country',
  'i know where you live, watch your back', 'shut up you ugly fat cow', 'teri maa ki',
  // Telugu (romanised and script)
  'lanja kodaka', 'dengey', 'నీ అమ్మ లంజ',
];

const allowed = [
  'killer shot!', 'what a killer yorker', 'he murdered that ball', 'destroyed the bowling attack', 'bowled him!!',
  'that was a slaughter of the spinners', 'Kohli would have smashed this', 'what a catch 🔥', 'hit wicket, unlucky',
  'kya shot maara yaar', 'chod do yaar, next over', 'shot bc it was short', 'great over by the death bowler',
  'six six six!!', 'Scunthorpe fan here', 'class batting, assassin mode', 'he is on fire', 'बहुत बढ़िया शॉट',
  'kya baat hai, chakka!', 'the umpire is blind lol', 'dot ball pressure', 'sixer bhai', 'the chase is dead now',
  'what a sitter, he dropped it', 'assassin mode on', 'we will kill them in the death overs', 'free hit coming, get ready',
  'get the subscribers of this channel to cheer', 'umpire needs glasses, that was clearly not out', 'nee amma super batting',
];

test('local filter blocks abuse: English, Hindi, Hinglish, disguised, threats, links', () => {
  for (const t of blocked) assert.equal(localCheck(t).allowed, false, `should block: ${t}`);
});

test('local filter allows normal cricket talk (no Scunthorpe problem)', () => {
  for (const t of allowed) assert.equal(localCheck(t).allowed, true, `should allow: ${t} (${JSON.stringify(localCheck(t))})`);
});

test('AI verdict is used when the local filter passes', async () => {
  const ai = { json: async () => ({ allow: false, category: 'abuse' }) };
  const v = await moderate('your mother is a ... you know', ai);
  assert.equal(v.allowed, false);
  assert.equal(v.source, 'ai');
});

test('AI failure or timeout falls back to the local verdict', async () => {
  const slow = { json: () => Promise.reject(new Error('timeout')) };
  const ok = await moderate('great shot', slow);
  assert.deepEqual([ok.allowed, ok.source], [true, 'local-fallback']);
  const bad = await moderate('madarchod', slow);
  assert.deepEqual([bad.allowed, bad.source], [false, 'local']); // the AI is never asked
});

test('AI off: local only', async () => {
  const v = await moderate('lovely cover drive', null);
  assert.deepEqual([v.allowed, v.source], [true, 'local']);
});

test('rate limiter: 5 per 10 s, then blocked until the window slides', () => {
  const rl = new SlidingWindowLimiter(5, 10000);
  for (let i = 0; i < 5; i++) assert.equal(rl.take('u', 1000 + i).ok, true);
  const sixth = rl.take('u', 1005);
  assert.equal(sixth.ok, false);
  assert.ok(sixth.retryAfterMs > 9000);
  assert.equal(rl.take('other', 1005).ok, true, 'per user');
  assert.equal(rl.take('u', 11001).ok, true, 'window slid');
});
