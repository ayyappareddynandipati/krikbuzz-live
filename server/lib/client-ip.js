// Who is calling? One answer for the WebSocket limit and every Express rate limit.
//
// Measured on the live link: a request passes Cloudflare, then Render's own proxies.
//  - X-Forwarded-For can't be used: its first entry is whatever the caller typed, and its last
//    entry is a Render proxy (10.x.x.x) that changes per request and is shared by all visitors.
//  - CF-Connecting-IP is written by Cloudflare. A request that brings its own is refused (403).
// We believe that header only on Render, where nobody can reach us without passing Cloudflare.
// Anywhere else (laptop, tests) the socket address is the caller.
import { isIP } from 'node:net';
import { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';

export function clientIp(req, behindCloudflare = config.behindCloudflare) {
  const cf = req.headers['cf-connecting-ip'];
  if (behindCloudflare && isIP(cf || '')) return cf;
  return req.socket.remoteAddress || 'unknown';
}

/** Rate limit key. An IPv6 visitor owns a whole address block, so the block counts as one visitor. */
export function clientKey(req) {
  return ipKeyGenerator(clientIp(req));
}
