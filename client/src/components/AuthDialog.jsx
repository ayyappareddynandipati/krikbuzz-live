import { useEffect, useRef, useState } from 'react';
import { api, saveSession } from '../lib/api.js';

// Sign in / create account in a native <dialog> (focus trap and Escape for free).
export function AuthDialog({ open, onClose, onSignedIn }) {
  const ref = useRef(null);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body = mode === 'login' ? { email: form.email, password: form.password } : form;
      const r = await api(`/api/auth/${mode === 'login' ? 'login' : 'signup'}`, { method: 'POST', body });
      saveSession(r.token, r.user);
      onSignedIn({ token: r.token, user: r.user });
      setForm({ email: '', password: '', name: '' });
      onClose();
    } catch (e2) {
      setErr(e2.status === 401 ? 'Wrong email or password.' : e2.status === 409 ? 'That email already has an account. Sign in instead.' : e2.message);
    } finally {
      setBusy(false);
    }
  }

  // Every time the dialog closes, the next open starts on "Sign in" with no old error.
  function handleClose() {
    setMode('login');
    setErr(null);
    onClose();
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <dialog ref={ref} className="auth" onClose={handleClose} aria-labelledby="auth-title">
      <form onSubmit={submit}>
        <h2 id="auth-title">{mode === 'login' ? 'Sign in' : 'Create your fan account'}</h2>
        {mode === 'signup' && (
          <label>
            Display name
            <input value={form.name} onChange={set('name')} required maxLength={40} autoComplete="nickname" />
          </label>
        )}
        <label>
          Email
          <input type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
        </label>
        <label>
          Password
          <input type="password" value={form.password} onChange={set('password')} required minLength={mode === 'signup' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          {mode === 'signup' && <small>At least 8 characters.</small>}
        </label>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="auth-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          <button className="btn" type="button" onClick={onClose}>Cancel</button>
        </div>
        <p className="auth-switch">
          {mode === 'login' ? 'New here? ' : 'Already have an account? '}
          <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setErr(null); }}>
            {mode === 'login' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
      </form>
    </dialog>
  );
}
