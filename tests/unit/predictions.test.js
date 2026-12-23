import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, pointsFor, nextOpenOver } from '../../server/predictions/logic.js';

test('buckets', () => {
  assert.equal(bucketOf(0), '0-5');
  assert.equal(bucketOf(5), '0-5');
  assert.equal(bucketOf(6), '6-10');
  assert.equal(bucketOf(10), '6-10');
  assert.equal(bucketOf(11), '11+');
  assert.equal(bucketOf(36), '11+');
});

test('points: 10 exact, 3 adjacent, 0 otherwise', () => {
  assert.equal(pointsFor('6-10', 7), 10);
  assert.equal(pointsFor('0-5', 7), 3);
  assert.equal(pointsFor('11+', 7), 3);
  assert.equal(pointsFor('0-5', 14), 0);
  assert.equal(pointsFor('11+', 2), 0);
  assert.equal(pointsFor('bogus', 2), 0);
});

test('open over is the one after the current over', () => {
  assert.deepEqual(nextOpenOver(null, 20), { loop: 1, innings: 1, over: 1 });
  assert.deepEqual(nextOpenOver({ loop: 3, innings: 1, over: 5 }, 20), { loop: 3, innings: 1, over: 6 });
});

test('last over of innings 1 opens innings 2 over 1', () => {
  assert.deepEqual(nextOpenOver({ loop: 3, innings: 1, over: 20 }, 20), { loop: 3, innings: 2, over: 1 });
  // all out in over 14
  assert.deepEqual(nextOpenOver({ loop: 3, innings: 1, over: 14, inningsComplete: true }, 20), { loop: 3, innings: 2, over: 1 });
});

test('end of the match opens over 1 of the next loop', () => {
  assert.deepEqual(nextOpenOver({ loop: 3, innings: 2, over: 20 }, 20), { loop: 4, innings: 1, over: 1 });
  assert.deepEqual(nextOpenOver({ loop: 3, innings: 2, over: 12, inningsComplete: true, matchComplete: true }, 20), { loop: 4, innings: 1, over: 1 });
});
