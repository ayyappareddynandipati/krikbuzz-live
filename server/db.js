// MongoDB connection and indexes. Native driver, no ORM.
import { MongoClient } from 'mongodb';
import { config } from './config.js';

let client;
let db;

export async function connectDb(uri = config.mongoUri, dbName = config.dbName) {
  client = new MongoClient(uri, { maxPoolSize: 20, serverSelectionTimeoutMS: 10000 });
  await client.connect();
  db = client.db(dbName);
  await ensureIndexes(db);
  return db;
}

export function getDb() {
  if (!db) throw new Error('db not connected');
  return db;
}

export async function closeDb() {
  await client?.close();
  client = undefined;
  db = undefined;
}

export const col = {
  users: () => getDb().collection('users'),
  matches: () => getDb().collection('matches'),
  balls: () => getDb().collection('balls'),
  predictions: () => getDb().collection('predictions'),
  chat: () => getDb().collection('chat'),
  commentary: () => getDb().collection('commentary'),
  summaries: () => getDb().collection('summaries'),
  aiUsage: () => getDb().collection('ai_usage'),
  leases: () => getDb().collection('leases'), // one document: which server runs the demo
  pushSubs: () => getDb().collection('push_subscriptions'),
};

async function ensureIndexes(d) {
  await Promise.all([
    d.collection('users').createIndex({ email: 1 }, { unique: true }),
    // one row per delivery; seq is unique and increasing per match, forever
    d.collection('balls').createIndex({ matchId: 1, seq: 1 }, { unique: true }),
    d.collection('balls').createIndex({ matchId: 1, loop: 1, innings: 1, over: 1 }),
    // one prediction per fan per over (loop + innings + over identify the over)
    d.collection('predictions').createIndex(
      { userId: 1, matchId: 1, loop: 1, innings: 1, over: 1 },
      { unique: true, name: 'one_prediction_per_over' },
    ),
    d.collection('predictions').createIndex({ matchId: 1, loop: 1, innings: 1, over: 1, status: 1 }),
    d.collection('predictions').createIndex({ matchId: 1, userId: 1 }),
    d.collection('chat').createIndex({ matchId: 1, createdAt: -1 }),
    d.collection('commentary').createIndex({ scriptId: 1, idx: 1 }, { unique: true }),
    d.collection('summaries').createIndex({ scriptId: 1, innings: 1 }, { unique: true }),
    d.collection('ai_usage').createIndex({ day: 1 }, { unique: true }),
    d.collection('push_subscriptions').createIndex({ endpoint: 1 }, { unique: true }),
  ]);
}
