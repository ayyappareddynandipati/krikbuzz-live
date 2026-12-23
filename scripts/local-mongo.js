// Local MongoDB for development without Atlas: node scripts/local-mongo.js
// Data is kept in .mongo-data/ so restarts keep seq/score (used by the restart test).
import { MongoMemoryServer } from 'mongodb-memory-server';
import fs from 'node:fs';

const port = Number(process.env.LOCAL_MONGO_PORT || 27018);
fs.mkdirSync('.mongo-data', { recursive: true });
const mongod = await MongoMemoryServer.create({
  instance: { port, dbPath: '.mongo-data', storageEngine: 'wiredTiger' },
});
console.log(`[local-mongo] running at ${mongod.getUri()}  (MONGODB_URI=mongodb://127.0.0.1:${port}/)`);
const stop = async () => { await mongod.stop({ doCleanup: false }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
