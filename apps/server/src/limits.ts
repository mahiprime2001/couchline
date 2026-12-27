// Protection against one visitor (or a few) keeping the server busy: how often each may ask, and how many yt-dlp
// processes may run at once.
import type { IncomingMessage } from 'node:http';
import { visitorKey } from '@wp/room';

const isLoopback = (ip: string): boolean => ip === '::1' || /^(::ffff:)?127\./.test(ip);

/**
 * Who is asking. Behind a proxy every request comes from the proxy's own address, so the real one is read from
 * X-Forwarded-For, but only when the proxy can be trusted: it runs on this computer (Vite, cloudflared, Caddy), or
 * TRUST_PROXY=1 says the server is only reachable through one (deploy/ sets it). Anyone else could write any address
 * in that header and get a fresh allowance each time. The nearest proxy adds its entry last, so it is read from the end.
 */
export function visitorOf(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? '';
  if (isLoopback(peer) || process.env.TRUST_PROXY === '1') {
    const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const real = chain.reverse().find((ip) => !isLoopback(ip));
    if (real) return visitorKey(real);
  }
  return visitorKey(peer);
}

/** Allows each visitor `max` requests in any `windowMs`. Returns 0 when allowed, otherwise the seconds to wait. */
export function createRateLimit(max: number, windowMs: number): (visitor: string) => number {
  const seen = new Map<string, number[]>();
  setInterval(() => {
    const now = Date.now();
    for (const [who, times] of seen) if (now - times[times.length - 1]! >= windowMs) seen.delete(who);
  }, windowMs).unref();
  return (visitor) => {
    const now = Date.now();
    const times = (seen.get(visitor) ?? []).filter((t) => now - t < windowMs);
    if (times.length >= max) return Math.max(1, Math.ceil((times[0]! + windowMs - now) / 1000));
    times.push(now);
    seen.set(visitor, times);
    return 0;
  };
}

/** Runs at most `max` jobs at once; up to `maxWaiting` more wait their turn, and the rest are refused. */
export function createGate(max: number, maxWaiting: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (job) => {
    if (running < max) running++;
    else {
      if (waiting.length >= maxWaiting) throw new Error('The server is busy right now. Try again in a moment.');
      await new Promise<void>((go) => waiting.push(go)); // the job that finishes hands its place over
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
