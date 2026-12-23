// Production entry point: node server/index.js
import { assertConfig } from './config.js';
import { startServer } from './server.js';
import { modules } from './modules.js';

assertConfig();
const app = await startServer({ modules });

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[krikbuzz] ${signal}: shutting down`);
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
