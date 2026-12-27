# Couchline

Watch videos together in a room, like a Discord channel. No accounts, no database, nothing kept after a room closes.

- **Link mode:** paste a YouTube link (or a direct .mp4/.webm/.mov link). Everyone stays in sync. A magnet link or `.torrent` link works too: only the host can add one, and the server downloads the biggest video or audio file in the torrent, then hosts it like an upload. Torrents need ffmpeg on the server, not yt-dlp.
- **Host stream:** the host plays a file from their own computer (or shares a tab/screen) and it streams live through the room server to the viewers. Nothing is stored on the server.
- **Live, rewind-only:** viewers can go back, never ahead of the host. A "Go live" button jumps back.
- **Voice and cameras:** encoded in the browser and passed on by the room server, so they work on any network. Everyone in the room sees and hears the people in voice; joining voice is only needed to send your own microphone and camera.
- **Rooms:** chat (memory only, gone when the room closes), people list, roles (host/mod), kick/mute, lock + password, queue with voting, polls, reactions, subtitles, QR invite.

## Run it locally

All you need on the machine is **Node.js 20+** (Windows, Linux or macOS, x64 or ARM). Everything else is fetched for that machine:

```bash
corepack enable        # gives you pnpm (comes with Node)
pnpm install           # also installs ffmpeg + ffprobe for this OS / CPU (npm packages ffmpeg-static, @ffprobe-installer/ffprobe)
pnpm setup-tools       # downloads yt-dlp and cloudflared for this OS / CPU into tools/ (git-ignored)
pnpm dev               # web on http://localhost:5173 + the Node rooms backend on :8787
pnpm dev:cf            # same, but with the Cloudflare Worker (wrangler) as the backend instead
```

The tools are never committed: `tools/` is git-ignored, and the big binaries come from their official releases (yt-dlp and cloudflared from their GitHub releases, ffmpeg/ffprobe from npm). The server picks each tool in this order and prints what it chose at start-up: an environment variable (`FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH`), then `tools/` (you can drop your own portable builds there, e.g. `tools/ffmpeg/ffmpeg.exe`), then the npm packages, then whatever is on the system PATH. A yt-dlp in `tools/` updates itself every time the server starts, because YouTube changes often and an old yt-dlp stops working.

The default backend is a plain Node server (`apps/server`): one process, nothing hidden, rooms stay alive while you edit the web app. The Cloudflare worker (`apps/worker`) runs the exact same room code (`packages/room`) and is the option for hosting on Cloudflare.

If `pnpm dev` says a port is in use, an old dev process is still running (on Windows, Ctrl+C sometimes leaves one behind). Stop it, or use the port Vite prints.

Open http://localhost:5173, make a room, then open the invite link in a second browser window (or another browser) to be the viewer.

Tips for testing alone: use two different browser profiles, or one normal window and one incognito window (each tab keeps its own session).

### A temporary HTTPS link (for phones, other computers, screen share and the microphone)

Browsers only allow screen sharing and the microphone on `https://` pages or `http://localhost`. With `pnpm dev` running, in a second terminal run:

```bash
pnpm tunnel       # prints https://<random-words>.trycloudflare.com
```

Open that address on any device, from any network. It is a free Cloudflare quick tunnel: no account, the address changes every time and stops when you close the terminal. Everything goes through the tunnel, including voice, cameras and the host stream, so devices on the same Wi-Fi get less delay by opening the computer's own address instead (`pnpm dev:https` serves it over https). `pnpm setup-tools` puts the official cloudflared for your OS in `tools/cloudflared` (ignored by git); an installed `cloudflared` works too. For `pnpm start` (everything on one port) use `pnpm tunnel -- 8787`. Anyone who has the address can open the site, so share it only with people you want in your rooms.

## Upload & host (YouTube-style, any format)

The host can press **☁️ Upload & host (any format)** in the room. The file goes to the server, **ffmpeg** cuts it into short chunks (HLS) and everyone plays those chunks, so any audio or video format works on every device, with sound. Playback starts as soon as the first chunks are ready while the rest keeps converting.

- **Needs the Node backend.** ffmpeg + ffprobe come with `pnpm install` (see above). The Cloudflare Worker backend cannot run ffmpeg, so there the button is disabled with an explanation.
- **Fast when it can be:** H.264 video is copied, not re-encoded, and sound is always converted to AAC (this is what fixes AC3/DTS files). Other video (HEVC, AV1, old codecs) is re-encoded to H.264, which depends on the server's CPU.
- **Not stored for long:** files live in `apps/server/.media`, are deleted when the room closes, after `MEDIA_TTL_HOURS` (default 6), and when a room has more than its 8 most recent videos (`MEDIA_PER_ROOM`). A server restart keeps finished videos of open rooms; one that was still converting is lost.
- **Links only reach public addresses.** yt-dlp and `.torrent` downloads refuse private ones (your router, other services on the server), including through a redirect. Set `ALLOW_PRIVATE_LINKS=1` to play videos from another device on your own network. The trackers and peers named inside a torrent are not filtered.
- **Request limits, per visitor:** 40 YouTube searches or link checks a minute, 40 video downloads in 10 minutes, 60 GIF searches a minute, and 10 wrong room passwords in 5 minutes. At most 4 YouTube lookups run at once. Everyone behind one home router counts as one visitor. If the server sits behind a proxy on another machine or container, set `TRUST_PROXY=1` (the Docker setup does), or all visitors share one allowance; never set it on a server people reach directly.
- **Limits (environment variables):** `MAX_UPLOAD_MB` (default 4096), `MAX_MEDIA_GB` total (default 20), one conversion at a time.
- **Several qualities and audio tracks.** A source taller than 360p is converted into 1080/720/480/360p (only the ones at or below its own size), and every audio track in the file becomes a selectable track, named from the file's own tags (for example "English", "Hindi commentary"). Text subtitles are extracted as WebVTT. Set `MEDIA_QUALITIES=original` to keep one quality only, which is much cheaper for a weak server (several qualities means several video encodes at once).
- **Player menu (⚙️):** quality (Auto or a fixed size), audio track, subtitles, and playback speed for viewers. Speed puts a viewer on their own timeline; "Go live" brings them back.

## More player and room tools

- **Keyboard shortcuts:** Space/K play-pause, ←/J back 5 s, →/L forward 5 s, ↑/↓ volume, M mute, F fullscreen, C subtitles. Viewers can still never go forward past the host.
- **Lock-screen, notification and headphone/media-key controls** (Media Session API) with the video's title.
- **Queue:** shuffle, and repeat (off / loop the list / repeat this video). Host and mods control both.
- **Appearance:** light or dark theme and an accent colour (Room tab). Saved in your browser only.
- **Only the host can upload** (checked with the room's secret host token). Hosted videos are played through the same synced, rewind-only player as links.
- **This uses the server's disk and bandwidth** (every viewer downloads the chunks from it), unlike the host stream, which is passed on live and never stored. You also host whatever people upload, so think about abuse and copyright before opening it to strangers.

## Tests

```bash
pnpm test         # unit tests (shared logic)
pnpm typecheck
pnpm smoke        # WebSocket protocol checks; needs `pnpm dev` running
pnpm smoke:voice  # voice, camera and host-stream relay checks (binary frames); needs `pnpm dev` running
pnpm e2e          # real Chrome: link mode + host-stream mode; needs `pnpm dev` and Chrome/Edge installed
pnpm e2e:fullscreen  # real Chrome: chat and cameras over a fullscreen picture, quieter video while someone talks
pnpm smoke:restart  # rooms survive a crash and a restart; starts its own server
pnpm e2e:restart  # the same in real Chrome, mid-video and mid-stream; needs `pnpm build` first
pnpm smoke:limits # request limits, password guessing and private links; starts its own server
pnpm e2e:voice    # real Chrome with a fake mic/camera: listening, speaking outline, mute badges, reconnecting
```

## Room lifetime

| Mode | Host leaves | Room closes |
|---|---|---|
| Link | Host rights pass to the longest-present member; the original host can reclaim | 1 min after the room is empty |
| Stream | Stream pauses ("host away"), viewers keep what they buffered; the host can resume from the saved position | 1 min after the room is empty |

### Restarts

Open rooms survive a restart or a crash of the Node server. People's pages reconnect by themselves, for about two minutes. What is playing, Up next, "Played", polls, roles, mutes, bans, the lock and the password all come back, and a host stream starts again from the host's page. A crash loses at most the last 3 seconds. A room nobody returns to is wiped after 2 minutes.

- **What is written to disk:** one small file, `apps/server/.state/rooms-<port>.json` (`STATE_DIR` moves it). It is rewritten while rooms are open and deleted when the last one closes. It holds room passwords and host tokens, so only the user the server runs as may read it (on Windows, whoever can read that folder). If you stop the server for good while rooms are open, the file stays until the next start, or until you delete it.
- **Chat is never written.** People who were in the room still see it on their own screen, but the pictures in it are gone and people who join later start with an empty chat.
- **`KEEP_ROOMS=0`** turns this off: a restart then closes every room, and nothing is written.
- **Cloudflare:** not supported there. Rooms close when the worker restarts.

## Limits (by design)

- **Host-stream is Chromium-only** (Chrome, Edge, Brave on desktop). It needs `MediaRecorder` + `MediaSource` + `captureStream()`.
- **Server bandwidth** is the ceiling: the host uploads the stream once and the server sends each viewer a copy, and every voice and camera is sent to everyone in the room. The cap is 8 viewers per streamed room. Quality presets: 0.8 / 1.5 / 2.5 Mbps; the app lowers it automatically if a viewer can't keep up.
- **Voice and cameras** need WebCodecs (a recent Chrome or Edge, including Chrome on Android) on an https page or localhost. Cameras start small and step up while the connection keeps up.
- **Rewind buffer** is kept in each viewer's memory, up to 30 minutes. A refresh loses it. Late joiners can rewind to the moment they joined.
- **YouTube** must allow embedding. Vimeo and other sites are not supported.
- Kick/ban applies to the browser tab's session; someone can rejoin from a new tab unless the room is locked or has a password.

## Deploy (when you're ready)

**Recommended: a server of your own, with Docker and automatic https.** Any small Linux server (a cloud VPS) works. Everything runs there, so friends join from any network with a fixed address, and rooms keep going when your own computer sleeps.

1. Rent a small Linux server and install Docker on it (most providers offer a ready image with Docker).
2. Point a domain or subdomain at the server's public IP (an `A` record, e.g. `watch.example.com`).
3. Open ports 80 and 443 in the server's firewall.
4. On the server:

   ```bash
   git clone https://github.com/<you>/couchline.git && cd couchline/deploy
   DOMAIN=watch.example.com docker compose up -d --build
   ```

5. Open `https://watch.example.com`. Caddy fetches and renews the https certificate by itself.

To update later: `git pull && DOMAIN=watch.example.com docker compose up -d --build` (this restarts the server; open rooms come back within seconds, see "Restarts"). Uploaded and downloaded videos are kept in a Docker volume for `MEDIA_TTL_HOURS` (6 by default) and then removed.

The server's **upload bandwidth** decides how many people a call or stream can hold: each camera, microphone and host stream goes to every person in the room from the server. As a rough guide, a camera is up to about 0.45 Mbps per viewer and a host stream 0.8 to 2.5 Mbps per viewer.

**Option A: any machine or VPS (Node 20+), one process, without Docker.** It serves the web app and the rooms backend together:

```bash
pnpm install
pnpm start        # builds the web app, then runs the server on http://0.0.0.0:8787  (PORT=80 pnpm start to change)
```

Put it behind HTTPS (Caddy, nginx, or a host like Render/Railway/Fly). HTTPS is required in production for the microphone, screen share and the file picker. Rooms survive a restart of that process (see "Restarts").

**Option B: Cloudflare (serverless, free tier):**

```bash
npx wrangler login
pnpm deploy       # builds the web app, deploys the Worker + Durable Object + static assets
```

No TURN or other relay service is needed: voice, cameras and the host stream all go through the room backend itself.

The Cloudflare backend runs the same room code and passes the same protocol, voice and stream tests, with two differences: there is no ffmpeg or yt-dlp (no uploads, conversions or site links), and Cloudflare's sockets do not report a backlog, so a viewer on a slow connection is not detected and skipped as it is on the Node server. Cloudflare also counts WebSocket messages for billing, and voice sends dozens per second per person, so check its Durable Objects pricing before using it for long calls.

## Layout

```
apps/web       React + Vite UI, host stream recorder / player, voice and cameras (WebCodecs)
apps/server    Node backend (default): HTTP API + WebSocket rooms + serves the built web app
apps/worker    Cloudflare backend: Worker + Durable Object wrapper around the same room code
packages/room  the room logic itself (sync, chat, queue, polls, roles, relaying voice, cameras and the host stream), backend-agnostic
packages/shared  message protocol (Zod), sync maths, link allowlist, subtitle parser
scripts        smoke + real-browser e2e tests
TASKS.md       task pipeline with honest status
```
