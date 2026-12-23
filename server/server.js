// Wires everything together. Used by index.js (production) and by tests.
import http from 'node:http';
import { config } from './config.js';
import { connectDb, closeDb } from './db.js';
import { createApp } from './app.js';
import { Registry } from './match/registry.js';
import { Hub } from './realtime/hub.js';
import { loadBallsSince } from './match/routes.js';
import { seedUsers } from './auth/routes.js';
import { createPredictions } from './predictions/service.js';
import { createSimulatorLease } from './match/lease.js';
import { enableScaleOut } from './realtime/scale.js';

export async function startServer({ port = config.port, mongoUri = config.mongoUri, dbName = config.dbName, quiet = false, modules = {} } = {}) {
  await connectDb(mongoUri, dbName);
  await seedUsers();

  const registry = new Registry();
  const hub = new Hub({ registry, loadBallsSince, decorateBall: (b) => commentary?.decorateBall(b) ?? b });
  const predictions = createPredictions({ registry, hub });

  // Optional modules are created by factories so this file stays small.
  const ctx = { registry, hub, predictions };
  const commentary = modules.commentary ? await modules.commentary(ctx) : null;
  ctx.commentary = commentary;
  const chat = modules.chat ? await modules.chat(ctx) : null;
  const ask = modules.ask ? await modules.ask(ctx) : null;
  const extras = [];
  const extraHooks = [];
  for (const make of modules.extras || []) {
    const x = await make(ctx);
    if (x?.mount) extras.push(x.mount);
    if (x?.onBall) extraHooks.push(x.onBall);
  }

  // Order matters: broadcast first (fans see the ball now), then everything else.
  registry.onRunner((runner) => {
    // a ball bowled by another server: show it to our fans; that server does the scoring and push
    runner.on('remoteBall', (ball) => {
      hub.broadcastBall(ball);
      commentary?.onBall(ball, runner);
    });
    runner.on('ball', (ball) => {
      hub.broadcastBall(ball);
      commentary?.onBall(ball, runner);
      predictions.onBall(ball, runner);
      for (const h of extraHooks) {
        try {
          h(ball, runner);
        } catch (e) {
          console.error('[extra] onBall failed', e.message);
        }
      }
    });
  });

  // G1: with REDIS_URL, broadcasts go through Redis and only the elected leader bowls.
  const scale = config.redisUrl ? await enableScaleOut({ hub, registry }) : null;
  const demo = await registry.startDemo();
  await scale?.election.start();
  const scoreMissed = () => predictions.catchUp().catch((e) => console.error('[predictions] catch-up failed', e.message));
  // Without Redis, a lease in MongoDB makes sure only one server bowls (deploys overlap two servers).
  // Whoever takes over also scores overs the old server had no time for.
  const lease = !scale && config.simulatorEnabled ? createSimulatorLease({ runner: demo, onLead: scoreMissed }) : null;
  scoreMissed();
  await lease?.start();
  commentary?.start?.();

  const app = createApp({ registry, hub, predictions, chat, ask, commentary, extras, scale, lease });
  const server = http.createServer(app);
  server.keepAliveTimeout = 65000; // longer than Render's proxy idle timeout
  hub.attach(server);
  // Render requires 0.0.0.0 and the PORT it gives (default 10000)
  await new Promise((resolve) => server.listen(port, config.host, resolve));
  const actualPort = server.address().port;
  if (!quiet) console.log(`[krikbuzz] listening on :${actualPort} (instance ${config.instanceId})`);

  async function close() {
    registry.stopAll();
    await lease?.release(); // first, so the next server continues without waiting
    await scale?.election.stop();
    await scale?.bus.close();
    commentary?.stop?.();
    hub.close();
    const closed = new Promise((r) => server.close(() => r()));
    server.closeAllConnections();
    await closed;
    await registry.get('demo')?.queue; // let an in-flight ball finish saving
    await closeDb();
  }

  return { server, app, registry, hub, predictions, commentary, chat, ask, port: actualPort, url: `http://localhost:${actualPort}`, close };
}
