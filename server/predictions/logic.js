// Pure prediction rules (unit tested).

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketOf(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for an adjacent bucket, 0 otherwise. */
export function pointsFor(predicted, actualRuns) {
  const a = BUCKETS.indexOf(bucketOf(actualRuns));
  const p = BUCKETS.indexOf(predicted);
  if (p < 0) return 0;
  if (p === a) return 10;
  if (Math.abs(p - a) === 1) return 3;
  return 0;
}

/**
 * Which over is open for predictions right now?
 * `last` = the delivery being bowled / just bowled ({loop, innings, over, inningsComplete, matchComplete}).
 * Rule: the over AFTER the current one is open; it locks when its first ball is bowled.
 */
export function nextOpenOver(last, oversPerInnings) {
  if (!last) return { loop: 1, innings: 1, over: 1 };
  const { loop, innings, over } = last;
  if (last.matchComplete) return { loop: loop + 1, innings: 1, over: 1 };
  if (last.inningsComplete) return innings === 1 ? { loop, innings: 2, over: 1 } : { loop: loop + 1, innings: 1, over: 1 };
  if (over >= oversPerInnings) return innings === 1 ? { loop, innings: 2, over: 1 } : { loop: loop + 1, innings: 1, over: 1 };
  return { loop, innings, over: over + 1 };
}
