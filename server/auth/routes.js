// POST /api/auth/signup, POST /api/auth/login, GET /api/auth/me
import express from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { config } from '../config.js';
import { parse, httpError } from '../lib/http.js';
import { hashPassword, verifyPassword } from './passwords.js';
import { signToken, publicUser, requireAuth } from './tokens.js';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const signupSchema = z.object({
  email,
  password: z.string().min(8, 'must be at least 8 characters').max(128),
  name: z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N} ._'-]+$/u, 'letters, numbers, spaces and . _ \' - only'),
}); // any "role" field is ignored: signup can never create an admin

const loginSchema = z.object({ email, password: z.string().min(1).max(128) });

// A dummy hash so a login for an unknown email takes as long as a real one.
let dummyHash;

export function authRouter() {
  const r = express.Router();

  r.post('/signup', async (req, res) => {
    const body = parse(signupSchema, req.body);
    const exists = await col.users().findOne({ email: body.email }, { projection: { _id: 1 } });
    if (exists) throw httpError(409, 'email_taken', 'Email already registered');
    const user = {
      email: body.email,
      name: body.name,
      role: 'fan',
      passwordHash: await hashPassword(body.password),
      createdAt: new Date(),
    };
    try {
      const { insertedId } = await col.users().insertOne(user);
      user._id = insertedId;
    } catch (e) {
      if (e?.code === 11000) throw httpError(409, 'email_taken', 'Email already registered');
      throw e;
    }
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  });

  r.post('/login', async (req, res) => {
    const body = parse(loginSchema, req.body);
    const user = await col.users().findOne({ email: body.email });
    dummyHash ||= await hashPassword('not-a-real-password');
    const ok = await verifyPassword(body.password, user?.passwordHash || dummyHash);
    if (!user || !ok) throw httpError(401, 'invalid_credentials', 'Wrong email or password');
    res.json({ token: signToken(user), user: publicUser(user) });
  });

  r.get('/me', requireAuth, (req, res) => {
    res.json({ user: { id: req.user.id, email: req.user.email, name: req.user.name, role: req.user.role } });
  });

  return r;
}

/** Create the two test logins from env passwords (idempotent). */
export async function seedUsers() {
  const seeds = [
    { email: config.seedFanEmail, password: config.seedFanPassword, name: 'Test Fan', role: 'fan' },
    { email: config.seedAdminEmail, password: config.seedAdminPassword, name: 'Test Admin', role: 'admin' },
  ];
  for (const s of seeds) {
    if (!s.password) continue;
    const existing = await col.users().findOne({ email: s.email });
    if (existing && (await verifyPassword(s.password, existing.passwordHash)) && existing.role === s.role) continue;
    await col.users().updateOne(
      { email: s.email },
      { $set: { name: s.name, role: s.role, passwordHash: await hashPassword(s.password) }, $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
  }
}
