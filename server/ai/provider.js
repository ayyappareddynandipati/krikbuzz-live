// LLM provider interface over OpenAI-compatible chat APIs: Groq first, then Google Gemini.
//
// provider.json({ model, system, user, maxTokens, timeoutMs, purpose }) -> parsed JSON object
//   model: a list ("a,b" or array). Plain names go to Groq; "gemini:<name>" goes to Gemini.
//          The first model that is usable answers; callers fall back to local rules after that.
// Guards:
//   - timeout per call (AbortController)
//   - HTTP 429: that model is skipped until its retry time (a daily limit: until the next reset)
//   - per-model daily budget, and a RESERVE: purpose "commentary" may not use a model's last
//     AI_RESERVE_FOR_LIVE requests, which are kept for Ask and moderation
// Callers ALWAYS have a local fallback; a null provider means "AI off".
import { config } from '../config.js';
import { col } from '../db.js';

export class AiUnavailable extends Error {}

// Pull the JSON object out of a reply (some models wrap it in <think> or prose).
export function extractJson(text) {
  const t = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error('reply was not JSON');
  }
}

/** Milliseconds to wait after a 429, from headers or the error text of either provider. */
export function retryDelayMs(res, bodyText, now = Date.now()) {
  const text = String(bodyText || '');
  // daily limits: Groq says "(RPD)", Gemini names a PerDay quota. Wait for the reset, not seconds.
  if (/\(RPD\)|\(TPD\)|per ?day/i.test(text)) {
    if (/gemini|generativelanguage|PerDay/i.test(text)) return msToNextPacificMidnight(now);
    const h = Number(res.headers.get('retry-after'));
    return Math.max(h * 1000 || 0, 15 * 60 * 1000);
  }
  const header = Number(res.headers.get('retry-after'));
  if (header) return header * 1000;
  const m = /retryDelay"?\s*:\s*"(\d+(?:\.\d+)?)s|retry in (\d+(?:\.\d+)?)\s*s/i.exec(text);
  if (m) return Math.ceil(Number(m[1] || m[2]) * 1000);
  return 30000;
}

function msToNextPacificMidnight(now) {
  const pt = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const next = new Date(pt);
  next.setHours(24, 5, 0, 0); // 00:05 Pacific
  return next - pt;
}

export function createProvider(opts = {}) {
  const cfg = { ...config, ...opts };
  const endpoints = {
    groq: cfg.groqApiKey ? { url: cfg.groqBaseUrl, key: cfg.groqApiKey } : null,
    gemini: cfg.geminiApiKey ? { url: cfg.geminiBaseUrl, key: cfg.geminiApiKey } : null,
  };
  if (!cfg.aiEnabled || (!endpoints.groq && !endpoints.gemini)) return null;

  const state = { day: today(), used: {}, cooldownUntil: {}, calls: 0, failures: 0, lastError: null, loaded: false, remaining: {}, last: null };

  async function loadUsage() {
    if (state.loaded) return;
    state.loaded = true;
    try {
      const doc = await col.aiUsage().findOne({ day: state.day });
      for (const [k, v] of Object.entries(doc?.models || {})) state.used[k.replace(/_/g, '.')] = v;
    } catch {
      /* no database (scripts/tests): count in memory only */
    }
  }

  function countRequest(model) {
    const d = today();
    if (d !== state.day) {
      state.day = d;
      state.used = {};
    }
    state.used[model] = (state.used[model] || 0) + 1;
    try {
      col.aiUsage().updateOne({ day: d }, { $inc: { requests: 1, [`models.${model.replace(/\./g, '_')}`]: 1 } }, { upsert: true }).catch(() => {});
    } catch {
      /* no database: in memory only */
    }
  }

  const parse = (m) => (m.startsWith('gemini:') ? { provider: 'gemini', name: m.slice(7), id: m } : { provider: 'groq', name: m.replace(/^groq:/, ''), id: m.replace(/^groq:/, '') });

  /** Why this model can't be used right now (null = usable). */
  function blocked(m, purpose) {
    if (!endpoints[m.provider]) return 'no key';
    if (Date.now() < (state.cooldownUntil[m.id] || 0)) return 'cooling down';
    const budget = m.provider === 'gemini' ? cfg.geminiDailyRequestBudget : cfg.aiDailyRequestBudget;
    const used = state.used[m.id] || 0;
    const reserve = purpose === 'commentary' ? cfg.aiReserveForLive : 0;
    if (used >= budget - reserve) return 'budget';
    // Groq tells us what is left for the whole account. Commentary may use a Groq model only when
    // Groq has already reported more than the reserve; unknown counts as reserved.
    if (purpose === 'commentary' && m.provider === 'groq' && !(state.remaining[m.id] > cfg.aiReserveForLive)) return 'reserved for Ask and moderation';
    return null;
  }

  async function json({ model = cfg.aiModelFast, purpose = 'live', ...rest }) {
    const models = (Array.isArray(model) ? model : String(model).split(',')).map((m) => m.trim()).filter(Boolean).map(parse);
    let last;
    for (const m of models) {
      const why = blocked(m, purpose);
      if (why) {
        last = new AiUnavailable(`${m.id}: ${why}`);
        continue;
      }
      try {
        return await callModel(m, rest);
      } catch (e) {
        last = e;
        // timeouts: stop (the caller's time is spent); rate limits and server errors: try the next model
        if (!(e instanceof AiUnavailable) || /timeout/.test(e.message)) throw e;
      }
    }
    throw last || new AiUnavailable('no model configured');
  }

  async function callModel(m, { system, user, maxTokens = 300, timeoutMs = 4000, temperature = 0.2 }) {
    await loadUsage();
    countRequest(m.id);
    state.calls++;
    const ep = endpoints[m.provider];
    const ctrl = new AbortController();
    // Gemini Flash-Lite answers in ~1-3 s; give it at least geminiMinTimeoutMs
    const timer = setTimeout(() => ctrl.abort(), m.provider === 'gemini' ? Math.max(timeoutMs, cfg.geminiMinTimeoutMs) : timeoutMs);
    const body = {
      model: m.name,
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
    // lowest reasoning setting each model accepts: short, fast, cheap
    if (/gpt-oss/.test(m.name)) body.reasoning_effort = 'low';
    else if (/^gemini-2\.5/.test(m.name)) body.reasoning_effort = 'none';
    else if (/^gemini-3/.test(m.name)) body.reasoning_effort = 'minimal';
    try {
      const res = await fetch(`${ep.url}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ep.key}` },
        body: JSON.stringify(body),
      });
      const remaining = res.headers.get('x-ratelimit-remaining-requests');
      if (remaining != null) state.remaining[m.id] = Number(remaining);
      if (res.status === 429) {
        const text = (await res.text().catch(() => '')).replace(/organization `[^`]+`/g, 'organization');
        const wait = retryDelayMs(res, `${m.provider} ${text}`);
        state.cooldownUntil[m.id] = Date.now() + wait;
        throw new AiUnavailable(`429 from ${m.id}, skipped for ${Math.round(wait / 1000)}s${wait >= 15 * 60 * 1000 ? ' (daily limit)' : ''}`);
      }
      if (res.status === 404) {
        // model retired or not available to this account: don't waste a call on it every time
        state.cooldownUntil[m.id] = Date.now() + 6 * 3600 * 1000;
        throw new AiUnavailable(`HTTP 404 from ${m.id} (model not available), skipped for 6h`);
      }
      if (!res.ok) throw new AiUnavailable(`HTTP ${res.status} from ${m.id}`);
      const data = await res.json();
      state.last = { model: m.id, usage: data.usage || null, remaining: state.remaining[m.id] ?? null };
      return extractJson(data?.choices?.[0]?.message?.content);
    } catch (e) {
      state.failures++;
      state.lastError = e.name === 'AbortError' ? `timeout (${m.id})` : e.message;
      if (e instanceof AiUnavailable) throw e;
      throw new AiUnavailable(state.lastError, { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: [endpoints.groq && 'groq', endpoints.gemini && 'gemini'].filter(Boolean).join('+'),
    json,
    blocked: (model, purpose) => blocked(parse(model), purpose),
    lastCall: () => state.last,
    status: () => ({
      providers: Object.keys(endpoints).filter((k) => endpoints[k]),
      models: { ask: cfg.aiModelSmart, moderation: cfg.aiModelModeration, commentary: cfg.aiModelCommentary },
      usedToday: state.used, groqRemaining: state.remaining, reserveForLive: cfg.aiReserveForLive,
      calls: state.calls, failures: state.failures, lastError: state.lastError,
      coolingDown: Object.fromEntries(Object.entries(state.cooldownUntil).filter(([, t]) => Date.now() < t).map(([k, t]) => [k, new Date(t).toISOString()])),
    }),
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}
