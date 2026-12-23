import { useEffect, useState, useCallback } from 'react';
import { api } from '../lib/api.js';

const BUCKETS = [
  { id: '0-5', label: '0 to 5', hint: 'Tight over' },
  { id: '6-10', label: '6 to 10', hint: 'Par' },
  { id: '11+', label: '11 or more', hint: 'Big over' },
];

// Same rule as the server (server/predictions/logic.js), used only for display.
export function nextOpenOver(last, oversPerInnings = 20) {
  if (!last) return null;
  const { loop, innings, over } = last;
  if (last.matchComplete) return { loop: loop + 1, innings: 1, over: 1 };
  if (last.inningsComplete || over >= oversPerInnings) return innings === 1 ? { loop, innings: 2, over: 1 } : { loop: loop + 1, innings: 1, over: 1 };
  return { loop, innings, over: over + 1 };
}

function lockEstimate(last, intervalMs) {
  if (!last) return null;
  // the open over locks at the first ball after the current over ends
  const legalLeft = last.overComplete ? 0 : 6 - last.ballInOver;
  const msSinceBall = Date.now() - last.ts;
  return Math.max(0, Math.round(((legalLeft + 1) * intervalMs - msSinceBall) / 1000));
}

export function Predict({ matchId, latest, match, session, onSignIn, leaderboardVersion }) {
  const [pick, setPick] = useState({ key: '', choice: '' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [mine, setMine] = useState(null);
  const [, tick] = useState(0);
  const open = nextOpenOver(latest, match?.oversPerInnings) || match?.openPrediction;
  const interval = match?.ballIntervalMs || 2500;
  const secs = lockEstimate(latest, interval);
  const openKey = open ? `${open.loop}-${open.innings}-${open.over}` : '';
  // form state belongs to one over: a new over starts with a clean form
  const choice = pick.key === openKey ? pick.choice : '';
  const setChoice = (c) => setPick({ key: openKey, choice: c });
  const msg = note && note.key === openKey ? note : null;
  const setMsg = (m) => setNote(m ? { ...m, key: openKey } : null);

  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const loadMine = useCallback(() => {
    if (!session) return;
    api(`/api/matches/${matchId}/predictions/me`, { token: session.token }).then(setMine).catch(() => {});
  }, [matchId, session]);
  useEffect(loadMine, [loadMine, leaderboardVersion]);

  const already = mine?.predictions?.find((p) => open && p.loop === open.loop && p.innings === open.innings && p.over === open.over);

  async function submit(e) {
    e.preventDefault();
    if (!choice || !open) return;
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { method: 'POST', token: session.token, body: { innings: open.innings, over: open.over, bucket: choice } });
      setMsg({ ok: true, text: `Locked in: ${BUCKETS.find((b) => b.id === choice).label} runs in over ${open.over}.` });
      loadMine();
    } catch (err) {
      setMsg({ ok: false, text: err.status === 409 ? `${err.message}.` : err.message });
      loadMine();
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <p className="muted">Waiting for the first ball…</p>;

  return (
    <div className="predict">
      <p className="predict-q">
        How many runs in <b>over {open.over}</b> of innings {open.innings}?
      </p>
      <p className="predict-lock" aria-live="off">
        {secs != null && secs <= 2 ? 'Locking now' : `Locks at the first ball of over ${open.over}, in about ${secs}s`}
      </p>
      <div className="lockbar" aria-hidden="true">
        <span style={{ width: `${Math.min(100, ((secs ?? 0) / ((7 * interval) / 1000)) * 100)}%` }} />
      </div>

      {!session ? (
        <p className="signin-prompt">
          <button type="button" className="btn btn-primary" onClick={onSignIn}>Sign in to predict</button> Exact bucket scores 10 points, the neighbouring bucket 3.
        </p>
      ) : already ? (
        <p className="predict-done">Your pick for over {open.over}: <b>{already.bucket}</b>. Results after the over.</p>
      ) : (
        <form onSubmit={submit}>
          <fieldset className="buckets">
            <legend className="sr-only">Runs in over {open.over}</legend>
            {BUCKETS.map((b) => (
              <label key={b.id} className={`bucket ${choice === b.id ? 'bucket-on' : ''}`}>
                <input type="radio" name="bucket" value={b.id} checked={choice === b.id} onChange={() => setChoice(b.id)} />
                <span className="bucket-label">{b.label}</span>
                <span className="bucket-hint">{b.hint}</span>
              </label>
            ))}
          </fieldset>
          <button className="btn btn-primary" type="submit" disabled={!choice || busy}>
            {busy ? 'Locking in…' : 'Lock in prediction'}
          </button>
        </form>
      )}
      {msg && <p className={msg.ok ? 'ok' : 'error'} role="alert">{msg.text}</p>}

      {session && mine && (
        <details className="mine">
          <summary>My predictions ({mine.points} points)</summary>
          {mine.predictions.length === 0 ? (
            <p className="empty">No predictions yet.</p>
          ) : (
            <ul>
              {mine.predictions.map((p) => (
                <li key={p.id}>
                  Inn {p.innings}, over {p.over}: {p.bucket}{' '}
                  {p.status === 'scored' ? <b>{p.points} pts ({p.actualRuns} runs)</b> : p.status === 'void' ? <span className="muted">void</span> : <span className="muted">waiting</span>}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  );
}

export function Leaderboard({ entries, session }) {
  if (entries == null) return <p className="muted">Loading the table…</p>;
  if (!entries.length) return <p className="empty">No scores yet. Predict the next over to get on the table.</p>;
  return (
    <ol className="leaders">
      {entries.map((e) => (
        <li key={e.userId} className={session?.user?.id === e.userId ? 'me' : ''}>
          <span className="rank">{e.rank}</span>
          <span className="lname">{e.name}{session?.user?.id === e.userId ? ' (you)' : ''}</span>
          <span className="lpts">{e.points}</span>
        </li>
      ))}
    </ol>
  );
}
