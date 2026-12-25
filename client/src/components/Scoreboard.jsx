// The sticky scoreboard: tin-plate score, overs, rates, chase line, last six balls, connection.
import { useEffect, useRef } from 'react';

// Publishes the board height as --board-h so focused content never hides under it.
function useBoardHeight() {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--board-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return ref;
}

export function ballToken(b) {
  if (b.wicket) return { text: 'W', kind: 'wicket', label: `wicket, ${b.wicket.playerOut} ${b.wicket.kind}` };
  if (b.extraType === 'wide') return { text: b.runs > 1 ? `${b.runs}wd` : 'wd', kind: 'extra', label: `wide, ${b.runs} run${b.runs > 1 ? 's' : ''}` };
  if (b.extraType === 'noball') return { text: b.runs > 1 ? `${b.runs}nb` : 'nb', kind: b.batRuns >= 4 ? 'boundary' : 'extra', label: `no-ball, ${b.runs} runs` };
  if (b.extraType === 'bye') return { text: `${b.runs}b`, kind: 'extra', label: `${b.runs} byes` };
  if (b.extraType === 'legbye') return { text: `${b.runs}lb`, kind: 'extra', label: `${b.runs} leg byes` };
  if (b.batRuns === 6) return { text: '6', kind: 'six', label: 'six' };
  if (b.batRuns === 4) return { text: '4', kind: 'boundary', label: 'four' };
  if (b.batRuns === 0) return { text: '•', kind: 'dot', label: 'dot ball' };
  return { text: String(b.batRuns), kind: 'runs', label: `${b.batRuns} run${b.batRuns > 1 ? 's' : ''}` };
}

function Plates({ value, label }) {
  return (
    <span className="plates" aria-hidden="true" title={label}>
      {String(value).split('').map((d, i) => (
        <span className="plate" key={`${i}-${d}`}>{d}</span>
      ))}
    </span>
  );
}

const STATUS_TEXT = {
  live: 'Live',
  connecting: 'Connecting',
  polling: 'Live (slower updates)', // no WebSocket: balls come over REST
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

export function ConnectionPill({ status }) {
  const s = status.state;
  return (
    <span className={`pill pill-${s}`} role="status">
      <span className="pill-dot" aria-hidden="true" />
      {STATUS_TEXT[s] || s}
      {s === 'reconnecting' && status.attempt > 1 ? ` (try ${status.attempt})` : ''}
    </span>
  );
}

export function Scoreboard({ match, latest, lastSix, status, fromCache }) {
  const boardRef = useBoardHeight();
  if (!match && !latest) {
    return (
      <header className="board board-loading" aria-busy="true" ref={boardRef}>
        <div className="board-inner">
          <p className="board-wait">Opening the scoreboard…</p>
        </div>
      </header>
    );
  }
  const card = match?.scorecard;
  const score = latest?.score || null;
  const inningsNo = latest?.innings ?? card?.current;
  const batting = latest?.battingTeam ?? card?.innings[card.current - 1]?.battingTeam;
  const bowling = latest?.bowlingTeam ?? card?.innings[card.current - 1]?.bowlingTeam;
  const runs = score?.runs ?? card?.innings[card.current - 1]?.runs ?? 0;
  const wkts = score?.wickets ?? card?.innings[card.current - 1]?.wickets ?? 0;
  const overs = score?.overs ?? card?.innings[card.current - 1]?.overs ?? '0.0';
  const rr = score?.runRate ?? card?.innings[card.current - 1]?.runRate ?? 0;
  const first = card?.innings?.[0];
  const chasing = inningsNo === 2 && score?.target;

  return (
    <header className="board" ref={boardRef}>
      <div className="board-inner">
        <div className="board-top">
          <p className="board-teams">
            <strong>{batting}</strong> <span className="vs">batting against</span> {bowling}
          </p>
          <ConnectionPill status={status} />
        </div>

        <div className="board-score" aria-label={`${batting} ${runs} for ${wkts} after ${overs} overs`}>
          <Plates value={runs} label="runs" />
          <span className="slash" aria-hidden="true">/</span>
          <Plates value={wkts} label="wickets" />
          <div className="board-side" aria-hidden="true">
            <span className="overs">{overs}<small> ov</small></span>
            <span className="rr">RR {Number(rr).toFixed(2)}</span>
          </div>
        </div>

        <p className="board-line">
          {chasing && latest?.score?.need != null ? (
            <>Need <b>{latest.score.need}</b> from <b>{latest.score.ballsLeft}</b> balls to reach {score.target}, required rate {latest.score.requiredRate}</>
          ) : latest?.matchComplete ? (
            <b>{latest.result}. Next match starts now.</b>
          ) : inningsNo === 2 && first ? (
            <>{first.battingTeam} made {first.runs}/{first.wickets}</>
          ) : (
            <>First innings, {match?.oversPerInnings || 20} overs a side</>
          )}
        </p>

        <div className="lastsix">
          <span className="lastsix-label" id="lastsix-label">Last 6</span>
          <ol className="tokens" aria-labelledby="lastsix-label">
            {lastSix.map((b) => {
              const t = ballToken(b);
              return (
                <li key={b.seq} className={`token token-${t.kind}`} aria-label={`${b.label}: ${t.label}`}>
                  {t.text}
                </li>
              );
            })}
            {lastSix.length === 0 && <li className="token token-empty">–</li>}
          </ol>
        </div>
        {fromCache && status.state !== 'live' && <p className="board-cached">Showing the last saved scorecard while we reconnect.</p>}
      </div>
    </header>
  );
}
