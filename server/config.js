// All configuration comes from environment variables (see .env.example).
import fs from 'node:fs';

if (fs.existsSync('.env') && !process.env.SKIP_DOTENV) process.loadEnvFile('.env');

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

export const config = {
  env: env.NODE_ENV || 'development',
  port: num(env.PORT, 3000),
  host: env.HOST || '0.0.0.0',
  mongoUri: env.MONGODB_URI || '',
  dbName: env.MONGODB_DB || 'krikbuzz',
  jwtSecret: env.JWT_SECRET || '',
  jwtExpiresIn: env.JWT_EXPIRES_IN || '12h',

  // simulator
  ballIntervalMs: num(env.BALL_INTERVAL_MS, 2300),
  oversPerInnings: num(env.OVERS_PER_INNINGS, 20),
  keepLoops: num(env.KEEP_LOOPS, 3), // how many recent loops of balls we keep
  simulatorEnabled: bool(env.SIMULATOR_ENABLED, true),

  // AI: Groq first, then Google Gemini (both OpenAI-compatible), then local rules.
  aiEnabled: bool(env.AI_ENABLED, true),
  groqApiKey: env.GROQ_API_KEY || '',
  groqBaseUrl: env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
  geminiApiKey: env.GEMINI_API_KEY || '',
  geminiBaseUrl: env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
  // Free tiers (checked 22 Dec 2026): Groq ~100 requests/day and 8,000 tokens/min PER MODEL
  // (safeguard: 2,000 tokens/min). Gemini limits are per model per project, shown only in the AI
  // Studio dashboard; daily quotas reset at midnight Pacific. Model lists: plain = Groq,
  // "gemini:" = Gemini. Later models are used when earlier ones are rate limited.
  aiModelFast: env.AI_MODEL_FAST || 'qwen/qwen3.8-27b,gemini:gemini-3.1-flash-lite', // calls that name no model
  aiModelModeration: env.AI_MODEL_MODERATION || 'openai/gpt-oss-safeguard-20b,qwen/qwen3.8-27b,gemini:gemini-3.1-flash-lite',
  aiModelSmart: env.AI_MODEL_SMART || 'openai/gpt-oss-20b,qwen/qwen3.8-27b,gemini:gemini-3.1-flash-lite', // Ask: question -> intent
  aiModelCommentary: env.AI_MODEL_COMMENTARY || 'openai/gpt-oss-120b,qwen/qwen3.8-27b,gemini:gemini-3.5-flash-lite', // offline generator, summaries
  aiDailyRequestBudget: num(env.AI_DAILY_REQUEST_BUDGET, 95), // per Groq model (Groq allows 100)
  geminiDailyRequestBudget: num(env.GEMINI_DAILY_REQUEST_BUDGET, 200), // per Gemini model; a daily 429 stops earlier
  aiReserveForLive: num(env.AI_RESERVE_FOR_LIVE, 30), // last N requests of each model are kept for Ask and moderation
  geminiMinTimeoutMs: num(env.GEMINI_MIN_TIMEOUT_MS, 4000),

  commentaryMinGapMs: num(env.COMMENTARY_MIN_GAP_MS, 4000),
  commentaryOversPerRequest: num(env.COMMENTARY_OVERS_PER_REQUEST, 1),
  commentaryWarmup: bool(env.COMMENTARY_WARMUP, true),
  commentarySeedFile: env.COMMENTARY_SEED_FILE || '', // '' = server/ai/commentary-seed.json, 'none' = don't seed
  moderationTimeoutMs: num(env.MODERATION_TIMEOUT_MS, 1500),
  askTimeoutMs: num(env.ASK_TIMEOUT_MS, 3000),

  // seeded test logins (passwords only from env)
  seedFanEmail: env.SEED_FAN_EMAIL || 'fan@krikbuzz.test',
  seedFanPassword: env.SEED_FAN_PASSWORD || '',
  seedAdminEmail: env.SEED_ADMIN_EMAIL || 'admin@krikbuzz.test',
  seedAdminPassword: env.SEED_ADMIN_PASSWORD || '',

  // limits
  maxWsPerIp: num(env.MAX_WS_PER_IP, 500),
  authLimitPerWindow: num(env.AUTH_LIMIT_PER_15MIN, 1000), // high enough that a 50-client test run (signup + login each) never hits it
  askLimitPerMin: num(env.ASK_LIMIT_PER_MIN, 60),
  behindCloudflare: bool(env.RENDER, false), // Render sets RENDER=true itself; see lib/client-ip.js

  // optional extras
  redisUrl: env.REDIS_URL || '',
  instanceId: env.INSTANCE_ID || `i-${process.pid}`,
  vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: env.VAPID_PRIVATE_KEY || '',
  vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.test',
};

export function assertConfig() {
  const missing = [];
  if (!config.mongoUri) missing.push('MONGODB_URI');
  else if (!/^mongodb(\+srv)?:\/\//.test(config.mongoUri)) missing.push('MONGODB_URI (must start with mongodb:// or mongodb+srv://)');
  if (!config.jwtSecret || config.jwtSecret.length < 32) missing.push('JWT_SECRET (32+ chars)');
  // in production the judges' test logins must exist
  if (config.env === 'production') {
    if (!config.seedFanPassword) missing.push('SEED_FAN_PASSWORD');
    if (!config.seedAdminPassword) missing.push('SEED_ADMIN_PASSWORD');
  }
  if (missing.length) throw new Error(`Missing or invalid environment variables: ${missing.join(', ')}. Set them in .env (local) or the Render dashboard.`);
  if (config.aiEnabled && !config.groqApiKey && !config.geminiApiKey) console.warn('[config] no GROQ_API_KEY or GEMINI_API_KEY: AI features use their local fallbacks');
  if (!config.vapidPublicKey || !config.vapidPrivateKey) console.warn('[config] no VAPID keys: wicket push notifications are off');
}
