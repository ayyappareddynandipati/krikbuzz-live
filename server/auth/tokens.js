// JWT helpers and the Express middlewares that enforce auth and roles.
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import { config } from '../config.js';
import { col } from '../db.js';
import { httpError } from '../lib/http.js';

export function signToken(user) {
  return jwt.sign({ sub: String(user._id), role: user.role, name: user.name }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.jwtExpiresIn,
  });
}

export function verifyToken(token) {
  return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
}

/** User id from a valid token, or null. No database call: used only to pick a rate limit key. */
export function userIdOf(req) {
  try {
    return verifyToken((req.get('authorization') || '').replace(/^Bearer\s+/i, '')).sub;
  } catch {
    return null;
  }
}

export function publicUser(u) {
  return { id: String(u._id), email: u.email, name: u.name, role: u.role };
}

/** Requires "Authorization: Bearer <token>". Loads the user so the role is always fresh from the DB. */
export async function requireAuth(req, _res, next) {
  const h = req.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) throw httpError(401, 'unauthorized', 'Missing bearer token');
  let payload;
  try {
    payload = verifyToken(m[1].trim());
  } catch {
    throw httpError(401, 'unauthorized', 'Invalid or expired token');
  }
  if (!ObjectId.isValid(payload.sub)) throw httpError(401, 'unauthorized', 'Invalid token');
  const user = await col.users().findOne({ _id: new ObjectId(payload.sub) }, { projection: { passwordHash: 0 } });
  if (!user) throw httpError(401, 'unauthorized', 'User no longer exists');
  req.user = { id: String(user._id), _id: user._id, name: user.name, email: user.email, role: user.role };
  next();
}

export function requireRole(role) {
  return (req, _res, next) => {
    if (!req.user) throw httpError(401, 'unauthorized', 'Login required');
    if (req.user.role !== role) throw httpError(403, 'forbidden', `Requires role ${role}`);
    next();
  };
}
