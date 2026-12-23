import { ballToken } from './Scoreboard.jsx';

// Ball-by-ball feed, newest first. Commentary arrives separately, linked by seq.
export function Feed({ balls, commentary, loading }) {
  if (loading) return <p className="muted">Loading the latest balls…</p>;
  if (!balls.length) return <p className="empty">No balls yet. The next delivery is about 3 seconds away.</p>;
  const list = [...balls].reverse();
  return (
    <ol className="feed">
      {list.map((b) => {
        const t = ballToken(b);
        const c = commentary[b.seq];
        return (
          <li key={b.seq} className={`feed-item feed-${t.kind}`}>
            <span className={`token token-${t.kind}`} aria-hidden="true">{t.text}</span>
            <div className="feed-body">
              <p className="feed-head">
                <span className="feed-over">{b.label}</span> {b.bowler} to {b.batter}
              </p>
              <p className="feed-text">{c ? c.text : <span className="muted">Commentary on its way…</span>}</p>
              <p className="feed-score">
                {b.battingTeam.split(' ')[0]} {b.score.runs}/{b.score.wickets}
                {b.overComplete && !b.inningsComplete ? ', end of over' : ''}
                {b.inningsComplete && !b.matchComplete ? ', innings over' : ''}
                {b.matchComplete ? `. ${b.result}` : ''}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
