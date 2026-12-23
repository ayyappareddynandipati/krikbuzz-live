import { useState } from 'react';
import { api } from '../lib/api.js';
import { VoiceButton } from './Voice.jsx';

const SUGGESTIONS = ['Who is the top scorer?', 'Best bowler so far?', 'What happened in the last over?', 'Current partnership?', 'What is the required rate?'];

export function Ask({ matchId }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState([]);
  const [err, setErr] = useState(null);

  async function ask(question) {
    const text = (question ?? q).trim();
    if (text.length < 2) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: text } });
      setItems((list) => [{ q: text, ...r, at: Date.now() }, ...list].slice(0, 8));
      setQ('');
    } catch (e) {
      setErr(e.status === 429 ? 'Too many questions in a minute. Wait a moment and ask again.' : e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ask">
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <label htmlFor="ask-input" className="sr-only">Your question about this match</label>
        <input id="ask-input" value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} placeholder="Ask about this match" autoComplete="off" />
        <VoiceButton onText={(t) => { setQ(t); ask(t); }} />
        <button className="btn btn-primary" type="submit" disabled={busy || q.trim().length < 2}>{busy ? 'Checking…' : 'Ask'}</button>
      </form>
      <div className="chips" role="group" aria-label="Example questions">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => ask(s)} disabled={busy}>{s}</button>
        ))}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      <div aria-live="polite">
        {items.length === 0 ? (
          <p className="empty">Answers come only from this match's recorded balls. If the data can't answer, it says so.</p>
        ) : (
          <ul className="answers">
            {items.map((it) => (
              <li key={it.at} className={it.refused ? 'refused' : ''}>
                <p className="aq">{it.q}</p>
                <p className="aa">{it.answer}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
