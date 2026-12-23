// G1 wiring: route hub broadcasts through Redis and let one instance lead the simulator.
import { createBus, createLeaderElection } from './bus.js';
import { config } from '../config.js';

export async function enableScaleOut({ hub, registry, url = config.redisUrl, instanceId = config.instanceId }) {
  const local = { ball: hub.broadcastBall.bind(hub), msg: hub.broadcast.bind(hub) };
  const bus = await createBus({
    url,
    instanceId,
    onMessage: (m) => {
      if (m.kind === 'ball') {
        if (m.from !== instanceId) registry.get(m.ball.matchId)?.applyRemote(m.ball);
        local.ball(m.ball);
      } else if (m.kind === 'msg') {
        local.msg(m.matchId, m.msg);
      }
    },
  });
  // From now on every broadcast goes through Redis (so all instances deliver it).
  hub.broadcastBall = (ball) => bus.publish({ kind: 'ball', ball });
  hub.broadcast = (matchId, msg) => bus.publish({ kind: 'msg', matchId, msg });

  const election = createLeaderElection({
    client: bus.pub,
    instanceId,
    onChange: async (isLeader) => {
      const demo = registry.get('demo');
      if (!demo || !config.simulatorEnabled) return;
      if (isLeader) {
        await demo.queue;
        await demo.init(); // resume exactly where the old leader stopped (MongoDB)
        demo.start();
      } else {
        demo.stop();
      }
    },
  });
  return { bus, election, status: () => ({ redis: true, leader: election.isLeader() }) };
}
