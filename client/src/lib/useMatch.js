// One hook owns all live match state: snapshot (REST) + live feed (WebSocket).
import { useEffect, useRef, useState, useCallback } from 'react';
import { api } from './api.js';
import { createFeed } from './feed.js';

const MAX_FEED = 80;
const CACHE_KEY = (id) => `kb.match.${id}`;

export function useMatch(matchId, { onAnnounce } = {}) {
  const [match, setMatch] = useState(() => readCache(matchId));
  const [balls, setBalls] = useState(() => readCache(matchId)?.lastSix || []);
  const [commentary, setCommentary] = useState({});
  const [leaderboard, setLeaderboard] = useState(null);
  const [chat, setChat] = useState(null);
  const [status, setStatus] = useState({ state: 'connecting' });
  const [error, setError] = useState(null);
  const [fromCache, setFromCache] = useState(() => !!readCache(matchId));
  const announce = useRef(onAnnounce);
  useEffect(() => {
    announce.current = onAnnounce;
  });
  const refreshTimer = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const { match: m } = await api(`/api/matches/${matchId}`);
      setMatch(m);
      setFromCache(false);
      writeCache(matchId, m);
      return m;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [matchId]);

  useEffect(() => {
    let feed;
    let cancelled = false;
    (async () => {
      const m = await refresh();
      if (cancelled) return;
      if (m) {
        setBalls(m.lastSix);
        const c = {};
        for (const b of m.lastSix) if (b.commentary) c[b.seq] = { text: b.commentary, source: b.commentarySource };
        setCommentary(c);
      }
      api(`/api/matches/${matchId}/leaderboard`).then((r) => !cancelled && setLeaderboard(r.leaderboard)).catch(() => !cancelled && setLeaderboard([]));
      api(`/api/matches/${matchId}/chat`).then((r) => !cancelled && setChat(r.messages)).catch(() => !cancelled && setChat([]));
      feed = createFeed({
        matchId,
        // started offline? resume from the cached snapshot's seq so replay fills the gap
        initialSeq: (m || readCache(matchId))?.seq ?? null,
        onStatus: (s) => {
          setStatus(s);
          if (s.state === 'live') refresh(); // back online: fresh scorecard
        },
        onBall: (b) => {
          setBalls((prev) => [...prev, b].slice(-MAX_FEED));
          if (b.commentary) setCommentary((c) => ({ ...c, [b.seq]: { text: b.commentary, source: b.commentarySource } }));
          announce.current?.(b);
          // keep the scorecard fresh, at most every ~2 s
          if (!refreshTimer.current) {
            refreshTimer.current = setTimeout(() => {
              refreshTimer.current = null;
              refresh();
            }, b.overComplete || b.wicket ? 300 : 2000);
          }
        },
        onMessage: (m2) => {
          if (m2.type === 'commentary') setCommentary((c) => ({ ...c, [m2.seq]: { text: m2.text, source: m2.source } }));
          else if (m2.type === 'leaderboard') setLeaderboard(m2.leaderboard);
          else if (m2.type === 'chat') setChat((list) => [...(list || []), m2.message].slice(-100));
          else if (m2.type === 'summary') announce.current?.({ summary: m2 });
        },
      });
    })();
    return () => {
      cancelled = true;
      feed?.stop();
      clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
    };
  }, [matchId, refresh]);

  return { match, balls, commentary, leaderboard, chat, status, error, fromCache, refresh };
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
