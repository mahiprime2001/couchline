// Request limits, room password guessing, and the guard that keeps pasted links off private addresses.
// Starts its own server (LIMITS_PORT, 8797 by default), so nothing else has to run. Only the "public site" check uses the internet.
//   node scripts/smoke-limits.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER = fileURLToPath(new URL('../apps/server', import.meta.url));
const PORT = Number(process.env.LIMITS_PORT ?? 8797);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, ok, x = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`);
  if (!ok) failures++;
};

const work = mkdtempSync(join(tmpdir(), 'couchline-limits-'));
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', MEDIA_DIR: join(work, 'media') };
delete env.ALLOW_PRIVATE_LINKS;
delete process.env.ALLOW_PRIVATE_LINKS;
const server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
const until = Date.now() + 60_000;
while (!log.includes('rooms backend ready') && server.exitCode === null && Date.now() < until) await sleep(100);

const { WebSocket: Socket } = createRequire(join(SERVER, 'package.json'))('ws');
const from = (ip) => ({ 'x-forwarded-for': ip });
/** Joins a room as a visitor with this address: the first answer (welcome or error). */
const join1 = (code, ip, extra) =>
  new Promise((resolve, reject) => {
    const ws = new Socket(`ws://127.0.0.1:${PORT}/ws/${code}`, { headers: from(ip) });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', nick: 'Tester', sessionId: crypto.randomUUID(), ...extra })));
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.t === 'welcome' || m.t === 'error') resolve({ ...m, ws });
    });
    ws.on('error', reject);
  });

let inside = null;
try {
  if (!log.includes('rooms backend ready')) throw new Error(`the server did not start:\n${log}`);

  // ---- how often one visitor may ask (an empty search is refused before yt-dlp starts, but still counts)
  const ask = async (ip) => (await fetch(`${BASE}/api/yt/search?q=`, { headers: from(ip) })).status;
  const first = [];
  for (let i = 0; i < 40; i++) first.push(await ask('203.0.113.1'));
  check('40 lookups in a minute are allowed', first.every((s) => s !== 429), first.join());
  const over = await fetch(`${BASE}/api/yt/search?q=`, { headers: from('203.0.113.1') });
  check('the 41st is refused, saying how long to wait', over.status === 429 && Number(over.headers.get('retry-after')) > 0, String(over.status));
  check('another visitor is not affected', (await ask('203.0.113.2')) !== 429);
  check('writing an extra address in the header does not give a new allowance', (await ask('198.51.100.7, 203.0.113.1')) === 429);
  for (let i = 0; i < 40; i++) await ask(`2001:db8:1:2::${i + 1}`);
  check('addresses of one IPv6 network count as one visitor', (await ask('2001:db8:1:2:ffff::9')) === 429 && (await ask('2001:db8:1:3::1')) !== 429);

  // ---- room password
  const { code } = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
  const host = await join1(code, '203.0.113.10', { create: true });
  host.ws.send(JSON.stringify({ t: 'roomSettings', password: 'right' }));
  await sleep(300);
  for (let i = 0; i < 12; i++) await join1(code, '203.0.113.20', {});
  check('opening the page without a password does not count as a guess', (await join1(code, '203.0.113.20', { password: 'right' })).t === 'welcome');
  const tries = [];
  for (let i = 0; i < 10; i++) tries.push((await join1(code, '203.0.113.21', { password: `guess${i}` })).message);
  check('10 wrong passwords get the usual answer', tries.every((m) => m === 'Wrong room password.'), tries.join('|'));
  const locked = await join1(code, '203.0.113.21', { password: 'right' });
  check('after that even the right one is refused for a while', locked.t === 'error' && /Too many/.test(locked.message), JSON.stringify(locked.message));
  check('other people can still join with the password', (await join1(code, '203.0.113.22', { password: 'right' })).t === 'welcome');

  // ---- links to private addresses
  for (const url of ['https://127.0.0.1:1/x', 'https://localhost/x', 'https://192.168.1.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://[::ffff:10.0.0.1]/x', 'https://2130706433/x']) {
    const r = await fetch(`${BASE}/api/yt/check?url=${encodeURIComponent(url)}`, { headers: from('203.0.113.30') });
    const body = await r.json();
    check(`link check refuses ${url}`, r.status === 422 && /private address/.test(body.error), `${r.status} ${body.error}`);
  }
  const grab = (url) =>
    fetch(`${BASE}/api/media/fetch?room=${code}`, { method: 'POST', headers: { 'x-host-token': host.hostToken, ...from('203.0.113.31') }, body: JSON.stringify({ url }) });
  for (const url of ['http://127.0.0.1:1/video', 'https://localhost/a.torrent']) {
    const r = await grab(url);
    check(`hosting refuses ${url}`, r.status === 400 && /private address/.test((await r.json()).error), String(r.status));
  }

  // ---- the proxy yt-dlp goes through: what stops a public page from redirecting to a private address
  let reached = 0;
  inside = createServer((_req, res) => {
    reached++;
    res.end('secret');
  });
  await new Promise((r) => inside.listen(0, '127.0.0.1', r));
  const port = inside.address().port;
  const { register } = await import(pathToFileURL(createRequire(join(SERVER, 'package.json')).resolve('tsx/esm/api')).href);
  register();
  const { startLinkGuard } = await import(pathToFileURL(join(SERVER, 'src/link-guard.ts')).href);
  const proxy = new URL(await startLinkGuard());
  const plain = (path) =>
    new Promise((resolve, reject) => request({ host: proxy.hostname, port: proxy.port, path }, (r) => (r.resume(), resolve(r.statusCode))).on('error', reject).end());
  const tunnel = (target) =>
    new Promise((resolve, reject) =>
      request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: target })
        .on('connect', (r, s) => (s.destroy(), resolve(r.statusCode)))
        .on('error', reject)
        .end(),
    );
  check('proxy refuses http to a private address', (await plain(`http://127.0.0.1:${port}/`)) === 403);
  check('proxy refuses http to a name that leads to one', (await plain(`http://localhost:${port}/`)) === 403);
  check('proxy refuses https to a private address', (await tunnel(`127.0.0.1:${port}`)) === 403);
  check('proxy refuses https to a name that leads to one', (await tunnel(`localhost:${port}`)) === 403);
  check('the private server was never reached', reached === 0, String(reached));
  const [web, secure] = [await plain('http://example.com/'), await tunnel('example.com:443')];
  check('proxy still reaches a public site', web === 200 && secure === 200, `${web} ${secure}`);
} catch (e) {
  check('the test ran to the end', false, e.stack);
} finally {
  inside?.close();
  server.kill();
  await sleep(300);
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll limit checks passed.');
process.exit(failures ? 1 : 0);
