// Realtime feed client: WebSocket with reconnect + replay.
// - Remembers the last seq it applied; reconnects with ?since=<lastSeq>.
// - Exponential backoff with jitter (0.5s, 1s, 2s ... max 15s).
// - Ignores duplicates (seq <= lastSeq). If a gap appears, fills it over REST.
// - If no message for 12s (balls come every 2.3s), assumes a dead link and reconnects.
// - While the WebSocket is down, asks for new balls over REST every 2.5s, so the score keeps moving.

const POLL_MS = 2500;
const SILENCE_MS = 12000;
const MAX_CATCH_UP = 80; // the page shows no more balls than this (MAX_BALLS in matchState.js)

export function createFeed({ matchId, onBall, onMessage, onStatus, initialSeq = null }) {
  let ws = null;
  let lastSeq = initialSeq;
  let attempt = 0;
  let stopped = false;
  let retryTimer = null;
  let watchdog = null;
  let pollTimer = null;
  let polling = false; // the last poll worked, so the score is moving without a WebSocket
  let filling = false;

  function setStatus(s, extra = {}) {
    const state = polling && (s === 'reconnecting' || s === 'connecting') ? 'polling' : s;
    onStatus?.({ state, attempt, lastSeq, ...extra });
  }

  function applyBall(ball) {
    if (lastSeq != null && ball.seq <= lastSeq) return; // duplicate
    if (lastSeq != null && ball.seq > lastSeq + 1) {
      catchUp(); // this ball is saved already, so the answer includes it
      return;
    }
    lastSeq = ball.seq;
    onBall(ball);
  }

  /** Fetch every ball after lastSeq. Returns true when the server answered. */
  async function catchUp() {
    if (filling || stopped) return false;
    filling = true;
    try {
      const r = await fetch(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${lastSeq ?? 0}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return false;
      const { balls, latestSeq } = await r.json();
      if (stopped) return false;
      if (lastSeq == null) {
        lastSeq = latestSeq; // nothing on screen yet: the page fetches the full match
        return true;
      }
      const recent = balls.slice(-MAX_CATCH_UP);
      // Away for too long, or the server no longer keeps those balls: jump ahead. The page sees
      // the jump in seq and fetches the full match.
      if (recent.length && recent[0].seq > lastSeq + 1) lastSeq = recent[0].seq - 1;
      for (const b of recent) applyBall(b);
      return true;
    } catch {
      return false; // the next poll or the next ball tries again
    } finally {
      filling = false;
    }
  }

  function startPolling() {
    if (pollTimer || stopped) return;
    pollTimer = setTimeout(async () => {
      const mine = pollTimer;
      const ok = await catchUp();
      if (pollTimer !== mine) return; // the WebSocket came back, or we went offline
      pollTimer = null;
      if (ok !== polling) {
        polling = ok;
        setStatus('reconnecting');
      }
      startPolling();
    }, POLL_MS);
  }

  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
    polling = false;
  }

  function armWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    }, SILENCE_MS);
  }

  function connect() {
    if (stopped) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ matchId });
    if (lastSeq != null) q.set('since', String(lastSeq));
    setStatus(attempt ? 'reconnecting' : 'connecting');
    ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
    armWatchdog(); // some networks never answer: do not wait for ever
    startPolling(); // stops as soon as the WebSocket is live
    ws.onopen = () => armWatchdog();
    ws.onmessage = (ev) => {
      armWatchdog();
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.type === 'ball') applyBall(m);
      else if (m.type === 'live') {
        attempt = 0;
        stopPolling();
        setStatus('live');
      } else if (m.type === 'hello' && lastSeq == null) {
        lastSeq = m.seq; // fresh start: snapshot came over REST, live from here
      } else if (m.type === 'gap') {
        lastSeq = Math.max(lastSeq ?? 0, m.oldestSeq - 1); // older balls are gone: replay starts here
      } else onMessage?.(m);
    };
    ws.onclose = () => {
      clearTimeout(watchdog);
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(15000, 500 * 2 ** (attempt - 1)) * (0.7 + Math.random() * 0.6);
      if (navigator.onLine === false) {
        stopPolling();
        setStatus('offline'); // the 'online' event reconnects us
        return;
      }
      startPolling();
      setStatus('reconnecting', { retryInMs: Math.round(delay) });
      retryTimer = setTimeout(connect, delay);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  const onOnline = () => {
    clearTimeout(retryTimer);
    if (!ws || ws.readyState > 1) connect();
  };
  window.addEventListener('online', onOnline);
  if (navigator.onLine === false) setStatus('offline');
  else connect();

  return {
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(watchdog);
      stopPolling();
      window.removeEventListener('online', onOnline);
      ws?.close();
    },
    get lastSeq() {
      return lastSeq;
    },
  };
}
