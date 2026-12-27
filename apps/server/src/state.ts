// Lets rooms survive a restart of the server (an update, a crash). The open rooms are written to one small file every
// few seconds and on shutdown, and read back at the next start. Chat is never written. A room is taken out of the file
// when it closes, and the file is deleted when no room is open.
// It holds the rooms' passwords and host tokens, so only the user the server runs as may read it.
//   KEEP_ROOMS=0 turns this off      STATE_DIR moves the file
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SavedRoom } from '@wp/room';
import type { SavedMedia } from './media.js';

export interface SavedState {
  rooms: SavedRoom[];
  media: SavedMedia[];
}

const VERSION = 1;
/** people's pages stop trying to reconnect long before this */
const MAX_AGE_MS = 10 * 60_000;
const EVERY_MS = 3000;

/** What was saved before the restart, or nothing when there is no file or it is old, damaged or from another version. */
export function loadState(file: string | null): SavedState {
  const none: SavedState = { rooms: [], media: [] };
  if (!file) return none;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return none; // no file: nothing was open
  }
  try {
    const s = JSON.parse(text) as SavedState & { v: number; at: number };
    if (s.v === VERSION && Date.now() - s.at < MAX_AGE_MS) return { rooms: s.rooms, media: s.media };
  } catch (e) {
    console.warn(`[state] ${file} could not be read, starting without the old rooms: ${(e as Error).message}`);
  }
  rmSync(file, { force: true });
  return none;
}

/** Keeps the file up to date. Returns a function that saves right now, for shutdown. */
export function keepState(file: string, collect: () => SavedState): () => void {
  let written = '';
  let writtenAt = 0;
  let warned = false;
  const save = (): void => {
    try {
      const state = collect();
      if (!state.rooms.length) {
        if (written !== '') rmSync(file, { force: true });
        written = '';
        return;
      }
      const body = JSON.stringify(state).slice(1);
      // unchanged: still rewritten once a minute, so the file does not look old when a quiet room is open
      if (body === written && Date.now() - writtenAt < 60_000) return;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      // written next to it, then swapped in: a crash halfway cannot leave half a file
      writeFileSync(`${file}.new`, `{"v":${VERSION},"at":${Date.now()},${body}`, { mode: 0o600 });
      renameSync(`${file}.new`, file);
      written = body;
      writtenAt = Date.now();
      warned = false;
    } catch (e) {
      if (!warned) console.warn(`[state] rooms could not be saved, so a restart would close them: ${(e as Error).message}`);
      warned = true;
    }
  };
  written = 'unknown'; // a file from before the restart is removed by the first save if no room came back
  setInterval(save, EVERY_MS).unref();
  return save;
}
