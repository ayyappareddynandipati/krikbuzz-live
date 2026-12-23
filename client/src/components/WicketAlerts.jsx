import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

// Bonus: wicket push notifications. Shown only where Web Push works and the server has keys.
const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function WicketAlerts({ matchId = 'demo' }) {
  const [key, setKey] = useState(null);
  const [state, setState] = useState('idle'); // idle | on | busy | denied | error

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    api(`/api/matches/${matchId}/push/key`).then((r) => alive && setKey(r.publicKey)).catch(() => {});
    navigator.serviceWorker.getRegistration().then(async (reg) => {
      const sub = await reg?.pushManager.getSubscription();
      if (alive && sub) setState('on');
    });
    return () => {
      alive = false;
    };
  }, [matchId]);

  if (!supported || !key) return null;

  async function enable() {
    setState('busy');
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return setState('denied');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
      await api(`/api/matches/${matchId}/push/subscribe`, { method: 'POST', body: { subscription: sub.toJSON() } });
      setState('on');
    } catch {
      setState('error');
    }
  }

  async function disable() {
    setState('busy');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api(`/api/matches/${matchId}/push/unsubscribe`, { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe();
    }
    setState('idle');
  }

  return (
    <div className="alerts">
      <h3 className="sub">Wicket alerts</h3>
      {state === 'on' ? (
        <p>You get a notification for every wicket. <button className="link" type="button" onClick={disable}>Turn off</button></p>
      ) : (
        <p>
          <button className="btn" type="button" onClick={enable} disabled={state === 'busy'}>Notify me of wickets</button>
          {state === 'denied' && <span className="error"> Notifications are blocked in your browser settings.</span>}
          {state === 'error' && <span className="error"> Could not turn on alerts in this browser.</span>}
        </p>
      )}
    </div>
  );
}
