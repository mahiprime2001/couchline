// Rooms survive a restart of the server: starts its own server (RESTART_PORT, 8795 by default), stops it, starts it
// again, and checks what came back and what must not.
//   node scripts/smoke-restart.mjs
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../apps/server', import.meta.url));
const PORT = Number(process.env.RESTART_PORT ?? 8795);
const BASE = `http://127.0.0.1:${PORT}`;
const work = mkdtempSync(join(tmpdir(), 'couchline-restart-'));
const STATE = join(work, 'state', `rooms-${PORT}.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (n, ok, x = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + x}`);
  if (!ok) failures++;
};
const until = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
};

let server;
let log = '';
async function start(env = {}) {
  log = '';
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', MEDIA_DIR: join(work, 'media'), STATE_DIR: join(work, 'state'), ...env },
  });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  if (!(await until(() => log.includes('rooms backend ready') || server.exitCode !== null, 60000)) || server.exitCode !== null) throw new Error(`the server did not start:\n${log}`);
}
/** SIGKILL is a crash: nothing runs on the way out. Windows has nothing else. */
async function stop(signal) {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill(signal);
  await gone;
}

function join1(code, id, extra = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/${code}`);
  const c = { ws, id, inbox: [], send: (m) => ws.send(JSON.stringify(m)), find: (p) => c.inbox.find(p), last: (t) => c.inbox.filter((m) => m.t === t).pop() };
  ws.onmessage = (e) => c.inbox.push(JSON.parse(e.data));
  ws.onopen = () => c.send({ t: 'join', nick: id.split('-')[0], sessionId: id, ...extra });
  return until(() => c.find((m) => m.t === 'welcome' || m.t === 'error')).then(() => ((c.first = c.find((m) => m.t === 'welcome' || m.t === 'error')), c));
}
const newCode = async () => (await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json()).code;

try {
  await start();
  // ---- a room with everything in it
  const A = await newCode();
  const host = await join1(A, 'Host-session-1', { create: true });
  const token = host.first.hostToken;
  const mod = await join1(A, 'Mod-session-1');
  const muted = await join1(A, 'Muted-session-1');
  const kicked = await join1(A, 'Kicked-session-1');
  host.send({ t: 'setRole', id: mod.id, role: 'mod' });
  host.send({ t: 'mute', id: muted.id, muted: true });
  host.send({ t: 'kick', id: kicked.id });
  host.send({ t: 'load', url: 'https://youtu.be/dQw4w9WgXcQ', title: 'First' });
  host.send({ t: 'queueAdd', url: 'https://youtu.be/9bZkp7q19f0', title: 'Second' });
  host.send({ t: 'control', action: 'seek', position: 100 });
  host.send({ t: 'pollCreate', question: 'Pizza?', options: ['Yes', 'No'] });
  host.send({ t: 'roomSettings', password: 'pw-secret', repeat: 'all' });
  host.send({ t: 'chat', text: 'chat-stays-private' });
  // ---- a hosted video, finished
  const clip = join(work, 'clip.mp4');
  spawnSync(createRequire(join(SERVER, 'package.json'))('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=d=6:s=320x240:r=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
  const { id } = await (await fetch(`${BASE}/api/media?room=${A}&name=clip.mp4`, { method: 'PUT', headers: { 'x-host-token': token }, body: readFileSync(clip) })).json();
  const media = async () => (await fetch(`${BASE}/api/media/${id}`)).json();
  await until(async () => (await media()).state === 'done', 30000);
  const entry = (await media()).entry;
  // ---- rooms playing copies that will be gone: one made from YouTube, one uploaded; and one whose host was handed the controls
  const lost = '00000000-0000-4000-8000-000000000000';
  const [B, C, D] = [await newCode(), await newCode(), await newCode()];
  const b = await join1(B, 'B-session-1', { create: true });
  b.send({ t: 'load', url: `http://localhost/media/${lost}/index.m3u8?yt=dQw4w9WgXcQ` });
  b.send({ t: 'control', action: 'seek', position: 50 });
  const c = await join1(C, 'C-session-1', { create: true });
  c.send({ t: 'load', url: `http://localhost/media/${lost}/index.m3u8` });
  const d1 = await join1(D, 'D1-session-1', { create: true });
  const d2 = await join1(D, 'D2-session-1');
  const d3 = await join1(D, 'D3-session-1');
  d1.ws.close();
  await until(() => d3.last('members')?.members.find((m) => m.id === d2.id)?.role === 'host');

  // ---- crash: only what was written in the last few seconds counts
  await sleep(4000);
  const file = readFileSync(STATE, 'utf8');
  check('chat is not written to the file', file.includes(A) && !file.includes('chat-stays-private'));
  if (process.platform !== 'win32') check('only this user can read the file', (statSync(STATE).mode & 0o077) === 0, (statSync(STATE).mode & 0o777).toString(8));
  await stop('SIGKILL');
  await start();
  const passed = 100;

  const mod2 = await join1(A, mod.id, { resume: mod.first.resume });
  const r = mod2.first.room;
  check('the room is open again after a crash, without asking for the password', mod2.first.t === 'welcome', JSON.stringify(mod2.first));
  const now = r.sync.position + (mod2.first.serverTime - r.sync.updatedAt) / 1000;
  check('the video goes on where everyone is by now', r.sync.videoId === 'dQw4w9WgXcQ' && r.sync.playing && now > passed + 4 && now < passed + 60, String(now));
  check('Up next, the poll and repeat are back', r.queue[0]?.title === 'Second' && r.poll?.question === 'Pizza?' && r.repeat === 'all');
  check('an organizer is an organizer again', mod2.first.you.role === 'mod', mod2.first.you.role);
  const fake = await join1(D, d2.id, { resume: 'not-the-key' });
  check("someone using the host's id without their key does not get the controls", fake.first.you.role === 'viewer', fake.first.you.role);
  const muted2 = await join1(A, muted.id, { resume: muted.first.resume });
  check('a muted person is still muted', muted2.first.you.muted === true);
  check('a kicked person still cannot join', (await join1(A, kicked.id)).first.code === 'banned');
  check('a new person still needs the password', (await join1(A, 'New-session-1')).first.code === 'bad_password');
  const host2 = await join1(A, host.id, { hostToken: token, resume: host.first.resume });
  check('the host is the host again', host2.first.you.role === 'host');
  check('the finished video is still there', (await media()).state === 'done' && (await (await fetch(`${BASE}/media/${id}/${entry}`)).text()).includes('#EXTM3U'));

  const bs = (await join1(B, b.id, { hostToken: b.first.hostToken })).first.room.sync;
  check('a lost copy of a YouTube video goes back to YouTube, at the same moment', bs.kind === 'youtube' && bs.url.includes('dQw4w9WgXcQ') && bs.position === 50, JSON.stringify(bs));
  const cr = (await join1(C, c.id, { hostToken: c.first.hostToken })).first.room;
  check('a lost upload is cleared, and the room is told', cr.sync.mode === 'idle' && cr.chat.some((m) => /upload it again/.test(m.text)), JSON.stringify(cr.sync));

  // ---- D: its host (handed the controls earlier) does not return, so after a while someone else gets them
  check('without a host, someone who is back takes over', await until(() => fake.last('members')?.members.some((m) => m.role === 'host'), 25000));

  // ---- closing rooms cleans up
  host2.send({ t: 'closeRoom' });
  await until(() => !existsSync(STATE) || !readFileSync(STATE, 'utf8').includes(A), 6000);
  check('a closed room is taken out of the file', !existsSync(STATE) || !readFileSync(STATE, 'utf8').includes(A));
  check('...and its video is deleted', !readdirSync(join(work, 'media')).includes(id));

  // ---- a normal stop (not on Windows, where a program cannot be asked to stop this way)
  if (process.platform !== 'win32') {
    const E = await newCode();
    const e = await join1(E, 'E-session-1', { create: true });
    await stop('SIGTERM'); // right away: only the save on the way out can have caught this room
    await start();
    check('a normal stop saves at once', (await join1(E, e.id, { hostToken: e.first.hostToken })).first.t === 'welcome');
  }

  await stop('SIGKILL');
  await start({ KEEP_ROOMS: '0' });
  check('KEEP_ROOMS=0 opens nothing again', (await join1(B, b.id, { hostToken: b.first.hostToken })).first.code === 'not_found');
} catch (e) {
  check('the test ran to the end', false, e.stack);
} finally {
  if (server?.exitCode === null) await stop('SIGKILL');
  await sleep(300);
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll restart checks passed.');
process.exit(failures ? 1 : 0);
