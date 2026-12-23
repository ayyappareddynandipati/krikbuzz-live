// Realtime feed client: WebSocket with reconnect + replay.
// - Remembers the last seq it applied; reconnects with ?since=<lastSeq>.
// - Exponential backoff with jitter (0.5s, 1s, 2s ... max 15s).
// - Ignores duplicates (seq <= lastSeq). If a gap appears, fills it over REST.
// - If no message for 12s (balls come every 2.5s), assumes a dead link and reconnects.

export function createFeed({ matchId, onBall, onMessage, onStatus, initialSeq = null }) {
  let ws = null;
  let lastSeq = initialSeq;
  let attempt = 0;
  let stopped = false;
  let retryTimer = null;
  let watchdog = null;
  let filling = false;

  const setStatus = (s, extra = {}) => onStatus?.({ state: s, attempt, lastSeq, ...extra });

  function applyBall(ball) {
    if (lastSeq != null && ball.seq <= lastSeq) return; // duplicate
    if (lastSeq != null && ball.seq > lastSeq + 1) {
      fillGap(lastSeq, ball);
      return;
    }
    lastSeq = ball.seq;
    onBall(ball);
  }

  async function fillGap(from, pending) {
    if (filling) return;
    filling = true;
    try {
      const r = await fetch(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${from}`);
      const { balls } = await r.json();
      for (const b of balls) applyBall(b);
    } catch {
      /* the reconnect path will retry */
    } finally {
      filling = false;
    }
    if (pending.seq > (lastSeq ?? 0)) applyBall(pending);
  }

  function armWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    }, 12000);
  }

  function connect() {
    if (stopped) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = new URLSearchParams({ matchId });
    if (lastSeq != null) q.set('since', String(lastSeq));
    setStatus(attempt ? 'reconnecting' : 'connecting');
    ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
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
        setStatus('live');
      } else if (m.type === 'hello' && lastSeq == null) {
        lastSeq = m.seq; // fresh start: snapshot came over REST, live from here
      } else onMessage?.(m);
    };
    ws.onclose = () => {
      clearTimeout(watchdog);
      if (stopped) return;
      attempt += 1;
      const delay = Math.min(15000, 500 * 2 ** (attempt - 1)) * (0.7 + Math.random() * 0.6);
      if (navigator.onLine === false) {
        setStatus('offline'); // the 'online' event reconnects us
        return;
      }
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
      window.removeEventListener('online', onOnline);
      ws?.close();
    },
    get lastSeq() {
      return lastSeq;
    },
  };
}
