// One hook owns all live match state: snapshot (REST) + live feed (WebSocket).
// Every ball updates the scoreboard and the scorecard in the same render (see matchState.js).
// If the WebSocket is down, the feed gets the balls over REST instead (state 'polling').
// The full match is fetched only on first load, after a reconnect, and on an innings or match change.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { createFeed } from './feed.js';
import { applyBall, applySnapshot, shouldRefetch } from './matchState.js';

const CACHE_KEY = (id) => `kb.match.${id}`;
// Every viewer sees the innings end at the same moment: spread their requests out.
const refetchDelay = () => 200 + Math.random() * 1800;

export function useMatch(matchId, { onAnnounce } = {}) {
  const [live, setLive] = useState(() => {
    const cached = readCache(matchId);
    return { match: cached, balls: cached?.lastSix || [] };
  });
  const [commentary, setCommentary] = useState(() => linesOf(readCache(matchId)?.lastSix || []));
  const [leaderboard, setLeaderboard] = useState(null);
  const [chat, setChat] = useState(null);
  const [status, setStatus] = useState({ state: 'connecting' });
  const [error, setError] = useState(null);
  const [fromCache, setFromCache] = useState(() => !!readCache(matchId));
  const announce = useRef(onAnnounce);
  useEffect(() => {
    announce.current = onAnnounce;
  });

  useEffect(() => {
    let feed;
    let cancelled = false;
    let timer = null;
    let state = null; // newest { match, balls }; React gets a copy through show()
    const show = (next) => {
      state = next;
      setLive(next);
    };

    async function fetchMatch() {
      try {
        const { match } = await api(`/api/matches/${matchId}`);
        if (cancelled) return;
        show(applySnapshot(state || { match: null, balls: [] }, match));
        setCommentary((c) => ({ ...c, ...linesOf(match.lastSix) }));
        setFromCache(false);
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e);
      }
    }

    function refetchSoon() {
      if (timer) return; // one is already on its way
      timer = setTimeout(async () => {
        await fetchMatch();
        timer = null;
      }, refetchDelay());
    }

    (async () => {
      await fetchMatch();
      if (cancelled) return;
      let wasPolling = false;
      let fresh = !!state; // false when we started offline from the saved copy
      if (!state) {
        const cached = readCache(matchId);
        state = { match: cached, balls: cached?.lastSix || [] };
      }
      api(`/api/matches/${matchId}/leaderboard`).then((r) => !cancelled && setLeaderboard(r.leaderboard)).catch(() => !cancelled && setLeaderboard([]));
      api(`/api/matches/${matchId}/chat`).then((r) => !cancelled && setChat(r.messages)).catch(() => !cancelled && setChat([]));
      feed = createFeed({
        matchId,
        // started offline? resume from the cached snapshot's seq so replay fills the gap
        initialSeq: state.match?.seq ?? null,
        onStatus: (s) => {
          setStatus(s);
          if (s.state !== 'live' && s.state !== 'polling') return;
          if (s.state === 'polling' && wasPolling) return; // same poll run, only a new retry
          wasPolling = s.state === 'polling';
          if (!fresh) refetchSoon(); // back online
          fresh = false; // the next 'live' is a reconnect
        },
        onBall: (b) => {
          show(applyBall(state, b));
          if (b.commentary) setCommentary((c) => ({ ...c, ...linesOf([b]) }));
          announce.current?.(b);
          if (shouldRefetch(state, b)) refetchSoon();
        },
        onMessage: (m) => {
          if (m.type === 'commentary') setCommentary((c) => ({ ...c, [m.seq]: { text: m.text, source: m.source } }));
          else if (m.type === 'leaderboard') setLeaderboard(m.leaderboard);
          else if (m.type === 'chat') setChat((list) => [...(list || []), m.message].slice(-100));
          else if (m.type === 'summary') announce.current?.({ summary: m });
        },
      });
    })();
    return () => {
      cancelled = true;
      feed?.stop();
      clearTimeout(timer);
    };
  }, [matchId]);

  // keep the offline copy as fresh as the screen, commentary included (it arrives after its ball)
  useEffect(() => {
    if (!live.match || live.match.partial || fromCache) return;
    const lastSix = live.balls.slice(-6).map((b) => {
      const line = commentary[b.seq];
      return line ? { ...b, commentary: line.text, commentarySource: line.source } : b;
    });
    writeCache(matchId, { ...live.match, lastSix });
  }, [matchId, live, commentary, fromCache]);

  return { match: live.match, balls: live.balls, commentary, leaderboard, chat, status, error, fromCache };
}

/** { seq: { text, source } } for the balls that carry their commentary. */
function linesOf(balls) {
  return Object.fromEntries(balls.filter((b) => b.commentary).map((b) => [b.seq, { text: b.commentary, source: b.commentarySource }]));
}

function readCache(id) {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY(id)) || 'null');
  } catch {
    return null;
  }
}

function writeCache(id, m) {
  try {
    localStorage.setItem(CACHE_KEY(id), JSON.stringify({ ...m, cachedAt: Date.now() }));
  } catch {
    /* storage full: ignore */
  }
}
