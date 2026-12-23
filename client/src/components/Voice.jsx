import { useRef, useState } from 'react';

// Voice "Ask the match" (bonus). Uses the browser's speech recognition where it exists
// (Chrome, Edge, Safari); the button is hidden elsewhere.
const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export function VoiceButton({ onText }) {
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState(null);
  const rec = useRef(null);
  if (!Recognition) return null;

  function toggle() {
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new Recognition();
    r.lang = 'en-IN';
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      const text = e.results?.[0]?.[0]?.transcript;
      if (text) onText(text);
    };
    r.onerror = (e) => setErr(e.error === 'not-allowed' ? 'Microphone blocked. Allow it in the browser to ask by voice.' : 'Could not hear that. Try again.');
    r.onend = () => setListening(false);
    rec.current = r;
    setErr(null);
    setListening(true);
    r.start();
  }

  return (
    <>
      <button type="button" className={`btn btn-icon ${listening ? 'btn-rec' : ''}`} onClick={toggle} aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Ask by voice'} title="Ask by voice">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" /></svg>
      </button>
      {err && <span className="error voice-err" role="alert">{err}</span>}
    </>
  );
}
