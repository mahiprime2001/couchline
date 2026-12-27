// Real-browser test of the fullscreen overlay (title, chat, cameras), of the same layout on phones that cannot go
// fullscreen, and of the video getting quieter while someone talks. Uses Chrome's fake microphone and camera.
// Needs `pnpm dev` running and Chrome or Edge installed.   node scripts/e2e-fullscreen.mjs
import { chromium } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:5173';
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + extra}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Waits until `fn` returns something true, for up to `ms`. */
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(100);
  }
  return false;
};

const work = mkdtempSync(join(tmpdir(), 'couchline-fullscreen-'));
const file = join(work, 'clip.mp4');
const ffmpeg = createRequire(new URL('../apps/server/package.json', import.meta.url))('ffmpeg-static');
const made = spawnSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=120:size=320x180:rate=10', '-f', 'lavfi', '-i', 'sine=duration=120', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', file]);
if (made.status !== 0) throw new Error(`could not make the test video: ${made.stderr}`);
const size = statSync(file).size;
const server = createServer((req, res) => {
  const [, a = '0', b] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  const start = Number(a);
  const end = b ? Number(b) : size - 1;
  res.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  createReadStream(file, { start, end }).pipe(res);
}).listen(0);
const videoUrl = `http://localhost:${server.address().port}/clip.mp4`;

const browser = await chromium.launch({
  channel: process.env.CHANNEL ?? 'chrome',
  headless: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const open = async (url, nick, options = {}, init) => {
  const ctx = await browser.newContext({ permissions: ['camera', 'microphone'], ...options });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto(url);
  if (nick) {
    await page.fill('input[placeholder="Your nickname"]', nick);
    await page.click('button:has-text("Join")');
    await page.waitForSelector('.stage video', { timeout: 10000 });
  }
  return page;
};

try {
  const host = await open(BASE);
  await host.fill('input[placeholder="e.g. Alex"]', 'Alex');
  await host.click('text=Create a room');
  await host.waitForURL(/\/r\/[A-Z0-9]{6}/);
  await host.fill('input[placeholder^="Paste a YouTube"]', videoUrl);
  await host.click('text=Play for everyone');
  await host.waitForSelector('.stage video', { timeout: 10000 });
  const [sam, phone] = await Promise.all([
    open(host.url(), 'Sam'),
    // an iPhone's browser has no requestFullscreen for a page's own elements
    open(host.url(), 'Pia', { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true }, () => {
      delete Element.prototype.requestFullscreen;
    }),
  ]);

  // ---- 1. the video gets quieter while someone talks, and the chosen volume is kept
  const volume = () => host.evaluate(() => document.querySelector('.stage video').volume);
  const near = async (x) => Math.abs((await volume()) - x) < 0.02;
  check('the video starts at the chosen volume (80%)', await until(() => near(0.8)), String(await volume()));
  await sam.click('button:has-text("Join voice")');
  await sam.click('button:has-text("Camera off")');
  check('while Sam talks, the video drops to 30% of that', await until(() => near(0.24)), String(await volume()));
  check('...without changing the saved volume', (await host.evaluate(() => localStorage.getItem('wp-volume'))) === '80');

  // ---- 2. real fullscreen
  await host.click('.controls button[aria-label="Fullscreen"], .controls button[title*="ullscreen"]');
  check('the player goes fullscreen', await until(() => host.evaluate(() => !!document.fullscreenElement)));
  check("Sam's camera is drawn over the picture", await host.waitForSelector('.fs-calls .call-tile:has-text("Sam")', { timeout: 5000 }).then(() => true, () => false));
  await sam.click('.tabs button:has-text("Chat")');
  await sam.fill('.chat-form input', 'hello from Sam');
  await sam.click('.chat-form button[type="submit"]');
  check('a new chat message floats over the picture', await host.waitForSelector('.chat-float:has-text("hello from Sam")', { timeout: 5000 }).then(() => true, () => false));
  await host.fill('.fs-chat input', 'hi Sam');
  await host.press('.fs-chat input', 'Enter');
  check('a message typed in fullscreen reaches the others', await sam.waitForSelector('.msg:has-text("hi Sam")', { timeout: 5000 }).then(() => true, () => false));
  const faded = (page, sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).opacity === '0', sel);
  check('controls and chat box fade out when nothing moves', await until(async () => (await faded(host, '.fs-chat')) && (await faded(host, '.controls')), 6000));
  await host.mouse.move(300, 300);
  await host.mouse.move(320, 320);
  check('...and come back when the mouse moves', await until(async () => !(await faded(host, '.fs-chat')), 2000));

  // ---- 3. a phone that cannot go fullscreen
  const button = phone.locator('.controls button[aria-label="Fullscreen"], .controls button[title*="ullscreen"]').first();
  await button.click();
  const box = () => phone.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect();
    return { stage: r('.stage').height, bottom: r('.controls').bottom, top: r('.controls').top, screen: innerHeight };
  });
  check('the player fills the phone screen', await until(async () => { const b = await box(); return b.stage === b.screen; }), JSON.stringify(await box()));
  const b = await box();
  check('the controls are on the screen, not below it', b.bottom <= b.screen + 1 && b.top > 0, JSON.stringify(b));
  check('controls and chat box fade out there too', await until(async () => (await faded(phone, '.fs-chat')) && (await faded(phone, '.controls')), 6000));
  await phone.touchscreen.tap(195, 300);
  check('a tap brings them back', await until(async () => !(await faded(phone, '.controls')), 2000));
  await button.click();
  check('the button leaves the full screen again', await until(() => phone.evaluate(() => !document.querySelector('.stage.pseudo-fs'))));

  // ---- 4. the volume returns when the talking stops
  await sam.click('button:has-text("Leave voice")');
  check('the volume returns when Sam stops talking', await until(() => near(0.8)), String(await volume()));
} catch (e) {
  check('the test ran to the end', false, e.message);
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll fullscreen checks passed.');
process.exit(failures ? 1 : 0);
