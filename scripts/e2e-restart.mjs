// Real-browser test of a server restart in the middle of a video and in the middle of a host stream.
// Starts its own server (RESTART_PORT, 8793 by default), which serves the built web app: run `pnpm build` first.
//   node scripts/e2e-restart.mjs
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const SERVER = fileURLToPath(new URL('../apps/server', import.meta.url));
const PORT = Number(process.env.RESTART_PORT ?? 8793);
const BASE = `http://localhost:${PORT}`;
const work = mkdtempSync(join(tmpdir(), 'couchline-e2e-restart-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, ok, x = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`);
  if (!ok) failures++;
};
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await sleep(150);
  }
  return false;
};

const clip = (name, seconds) => {
  const file = join(work, name);
  const made = spawnSync(createRequire(join(SERVER, 'package.json'))('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=d=${seconds}:s=320x180:r=15`, '-f', 'lavfi', '-i', `sine=d=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file]);
  if (made.status !== 0) throw new Error(`could not make ${name}: ${made.stderr}`);
  return file;
};
const files = { '/long.mp4': clip('long.mp4', 120), '/short.mp4': clip('short.mp4', 12) };
const videos = createServer((req, res) => {
  const file = files[req.url];
  const size = statSync(file).size;
  const [, a = '0', b] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  const end = b ? Number(b) : size - 1;
  res.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-range': `bytes ${a}-${end}/${size}`, 'content-length': end - a + 1 });
  createReadStream(file, { start: Number(a), end }).pipe(res);
}).listen(0);
const videoUrl = (name) => `http://localhost:${videos.address().port}/${name}`;

let server;
async function start() {
  let log = '';
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER, env: { ...process.env, PORT: String(PORT), MEDIA_DIR: join(work, 'media'), STATE_DIR: join(work, 'state') } });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  if (!(await until(async () => log.includes('rooms backend ready'), 60000))) throw new Error(`the server did not start:\n${log}`);
}
async function stop() {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}

const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
const page = async (init) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { delete window.showOpenFilePicker; });
  if (init) await ctx.addInitScript(init);
  return ctx.newPage();
};
const createRoom = async (nick) => {
  const p = await page();
  await p.goto(BASE);
  await p.fill('input[placeholder="e.g. Alex"]', nick);
  await p.click('text=Create a room');
  await p.waitForURL(/\/r\/[A-Z0-9]{6}/);
  await p.waitForSelector('.room');
  return p;
};
const join1 = async (url, nick, init) => {
  const p = await page(init);
  await p.goto(url);
  await p.fill('input[placeholder="Your nickname"]', nick);
  await p.click('button:has-text("Join")');
  await p.waitForSelector('.room');
  return p;
};
const video = (p) => p.evaluate(() => { const v = document.querySelector('.video-area video'); return v && { cur: v.currentTime, paused: v.paused, src: v.currentSrc, w: v.videoWidth }; });
const moving = async (p) => {
  const a = await video(p);
  await sleep(700);
  const b = await video(p);
  return !!a && !!b && b.w > 0 && b.cur > a.cur + 0.2;
};
const reconnecting = (p) => p.locator('.banner:has-text("Reconnecting")').count().then((n) => n > 0);

try {
  await start();
  const [host, ending, streamer] = await Promise.all([createRoom('Alex'), createRoom('Eve'), createRoom('Stream')]);
  await host.fill('input[placeholder^="Paste a YouTube"]', videoUrl('long.mp4'));
  await host.click('text=Play for everyone');
  const viewer = await join1(host.url(), 'Sam');
  await viewer.click('.tabs button:has-text("Chat")');
  await viewer.fill('.chat-form input', 'hello before the restart');
  await viewer.click('.chat-form button[type="submit"]');
  await host.locator('.msg:has-text("hello before the restart")').waitFor();

  const [chooser] = await Promise.all([streamer.waitForEvent('filechooser'), streamer.click('text=Choose a video file')]);
  await chooser.setFiles(files['/long.mp4']);
  await streamer.waitForSelector('text=STREAMING', { timeout: 20000 });
  const [direct, relayed] = await Promise.all([join1(streamer.url(), 'Direct'), join1(streamer.url(), 'Relayed', () => { delete window.RTCPeerConnection; })]);
  check('before: both viewers see the stream', (await until(() => moving(direct))) && (await until(() => moving(relayed))));

  // a 12-second video with another one behind it: it ends while the server is down
  await ending.fill('input[placeholder^="Paste a YouTube"]', videoUrl('short.mp4'));
  await ending.click('text=Play for everyone');
  await ending.waitForSelector('.video-area video');
  await ending.click('.tabs button:has-text("Queue")');
  await ending.fill('input[aria-label="Search YouTube or paste a link"]', videoUrl('long.mp4'));
  await ending.keyboard.press('Enter');
  await sleep(4000); // a crash loses at most the last 3 seconds
  const before = await video(host);

  await stop();
  check('the page notices', await until(() => reconnecting(viewer)));
  check('the video keeps playing meanwhile', await moving(viewer));
  await until(async () => { const v = await ending.evaluate(() => document.querySelector('.video-area video')?.ended); return v; }, 15000);
  await start();

  check('host and viewer reconnect by themselves', await until(async () => !(await reconnecting(host)) && !(await reconnecting(viewer))));
  const [h, v] = [await video(host), await video(viewer)];
  check('the video did not jump back or stop', !v.paused && v.cur > before.cur + 3 && Math.abs(h.cur - v.cur) < 2, JSON.stringify({ before, h, v }));
  check('the host still has the controls', (await host.locator('text=Play for everyone').count()) === 1);
  check('the chat is still on screen', (await viewer.locator('.msg:has-text("hello before the restart")').count()) === 1);
  check('a video that ended meanwhile gives way to the next one', await until(async () => (await video(ending)).src.endsWith('/long.mp4')), JSON.stringify(await video(ending)));
  check('the stream comes back by itself, directly', await until(() => moving(direct), 30000), JSON.stringify(await video(direct)));
  check('...and through the server', await until(() => moving(relayed), 30000), JSON.stringify(await video(relayed)));
} catch (e) {
  check('the test ran to the end', false, e.stack);
} finally {
  await browser.close();
  if (server?.exitCode === null) await stop();
  videos.close();
  videos.closeAllConnections();
  await sleep(300);
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll restart checks passed.');
process.exit(failures ? 1 : 0);
