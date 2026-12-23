import { useCallback, useEffect, useRef, useState } from 'react';
import { useMatch } from './lib/useMatch.js';
import { getSession, clearSession } from './lib/api.js';
import { Scoreboard } from './components/Scoreboard.jsx';
import { Feed } from './components/Feed.jsx';
import { Predict, Leaderboard } from './components/Predict.jsx';
import { Chat } from './components/Chat.jsx';
import { Ask } from './components/Ask.jsx';
import { Scorecard } from './components/Scorecard.jsx';
import { AuthDialog } from './components/AuthDialog.jsx';
import { SummaryCard } from './components/Summary.jsx';
import { WicketAlerts } from './components/WicketAlerts.jsx';

const MATCH_ID = 'demo';
const TABS = [
  { id: 'live', label: 'Live' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
  { id: 'card', label: 'Scorecard' },
];

function describeForScreenReader(b) {
  if (b.summary) return `Innings summary: ${b.summary.text}`;
  const who = `${b.batter}`;
  if (b.wicket) return `Wicket! ${b.wicket.playerOut} out, ${b.wicket.kind}. ${b.battingTeam} ${b.score.runs} for ${b.score.wickets}.`;
  if (b.batRuns === 6) return `Six by ${who}. ${b.score.runs} for ${b.score.wickets}.`;
  if (b.batRuns === 4) return `Four by ${who}. ${b.score.runs} for ${b.score.wickets}.`;
  if (b.matchComplete) return `${b.result}.`;
  if (b.overComplete) return `End of over ${b.over}. ${b.battingTeam} ${b.score.runs} for ${b.score.wickets}.`;
  return null; // dots and singles are not announced: too chatty
}

export default function App() {
  const [session, setSession] = useState(getSession);
  const [authOpen, setAuthOpen] = useState(false);
  const [tab, setTab] = useState('live');
  const [announcement, setAnnouncement] = useState('');
  const [summary, setSummary] = useState(null);
  const tabRefs = useRef({});

  const onAnnounce = useCallback((b) => {
    if (b.summary) setSummary(b.summary);
    const text = describeForScreenReader(b);
    if (text) setAnnouncement(text);
  }, []);

  const { match, balls, commentary, leaderboard, chat, status, error, fromCache } = useMatch(MATCH_ID, { onAnnounce });
  const latest = balls.at(-1) || null;
  const lastSix = balls.slice(-6);
  const loading = !match && !error;

  useEffect(() => {
    // session expired while the page was open
    const t = setInterval(() => {
      if (session && !getSession()) setSession(null);
    }, 60000);
    return () => clearInterval(t);
  }, [session]);

  function onTabKey(e, i) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const n = TABS.length;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
    setTab(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  }

  const panel = (id, title, children, extraClass = '') => (
    <section
      id={`panel-${id}`}
      role="tabpanel"
      aria-labelledby={`tab-${id}`}
      className={`panel panel-${id} ${tab === id ? 'is-active' : ''} ${extraClass}`}
    >
      <h2 className="panel-title">{title}</h2>
      {children}
    </section>
  );

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to match</a>
      <div className="topbar">
        <span className="brand">Krikbuzz <em>Live</em></span>
        <span className="who">
          {session ? (
            <>
              <span className="who-name">{session.user.name}{session.user.role === 'admin' ? ' (admin)' : ''}</span>
              <button className="link" type="button" onClick={() => { clearSession(); setSession(null); }}>Sign out</button>
            </>
          ) : (
            <button className="btn btn-small" type="button" onClick={() => setAuthOpen(true)}>Sign in</button>
          )}
        </span>
      </div>

      <Scoreboard match={match} latest={latest} lastSix={lastSix} status={status} fromCache={fromCache} />

      {error && !match && (
        <p className="error banner" role="alert">Could not load the match. {error.message} Retrying when the connection is back.</p>
      )}
      {summary && <SummaryCard summary={summary} onClose={() => setSummary(null)} />}

      <nav className="tabs" role="tablist" aria-label="Match sections">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            ref={(el) => (tabRefs.current[t.id] = el)}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={(e) => onTabKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main id="main" className="grid">
        {panel('live', 'Ball by ball', <Feed balls={balls} commentary={commentary} loading={loading} />)}
        {panel('predict', 'Predict the next over', (
          <>
            <Predict matchId={MATCH_ID} latest={latest} match={match} session={session} onSignIn={() => setAuthOpen(true)} leaderboardVersion={leaderboard} />
            <h3 className="sub">Leaderboard</h3>
            <Leaderboard entries={leaderboard} session={session} />
            <WicketAlerts />
          </>
        ))}
        {panel('chat', 'Fan chat', <Chat matchId={MATCH_ID} messages={chat} session={session} onSignIn={() => setAuthOpen(true)} />)}
        {panel('ask', 'Ask the match', <Ask matchId={MATCH_ID} />)}
        {panel('card', 'Scorecard', <Scorecard match={match} fromCache={fromCache} />, 'panel-wide')}
      </main>

      <footer className="foot">
        A fictional demo match plays on a loop, one ball about every 2.5 seconds. Commentary is AI-written ahead of time from ball data.
      </footer>

      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} onSignedIn={setSession} />
    </div>
  );
}
