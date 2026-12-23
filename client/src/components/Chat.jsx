import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';

// Chat text is rendered as React text nodes, so HTML in a message is shown, never run.
export function Chat({ matchId, messages, session, onSignIn }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const listRef = useRef(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function send(e) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/matches/${matchId}/chat`, { method: 'POST', token: session.token, body: { text: t } });
      setText('');
    } catch (e2) {
      if (e2.status === 429) setErr(`Slow down: 5 messages per 10 seconds. Try again in ${Math.ceil((e2.body?.retryAfterMs || 1000) / 1000)}s.`);
      else if (e2.status === 422) setErr(`Not sent. ${e2.body?.reason ? `Reason: ${e2.body.reason}.` : 'It breaks the chat rules.'}`);
      else if (e2.status === 401) setErr('Your session expired. Sign in again.');
      else setErr(e2.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chat">
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        tabIndex={0}
        aria-label="Chat messages"
      >
        {messages == null ? (
          <p className="muted">Loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="empty">No messages yet. Say something about that last over.</p>
        ) : (
          <ul>
            {messages.map((m) => (
              <li key={m.id}>
                <span className={`cname ${m.role === 'admin' ? 'cadmin' : ''}`}>{m.name}</span> <span className="ctext">{m.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {session ? (
        <form className="chat-form" onSubmit={send}>
          <label htmlFor="chat-input" className="sr-only">Message</label>
          <input id="chat-input" value={text} maxLength={280} onChange={(e) => setText(e.target.value)} placeholder="Say something to other fans" autoComplete="off" />
          <button className="btn btn-primary" type="submit" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
        </form>
      ) : (
        <p className="signin-prompt">
          <button type="button" className="btn btn-primary" onClick={onSignIn}>Sign in to chat</button> Anyone can read along.
        </p>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
