import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatMsg } from '@wp/shared';
import { send, useRoom } from '../lib/room';
import { CallGrid } from './CallGrid';

/** how long a chat message floats over a fullscreen picture */
const FLOAT_MS = 30_000;
/** the most messages on the picture at once */
const FLOAT_MAX = 4;

/** A coloured circle with the first letter of the name: the person's icon, the same colour for the same name. */
export function ChatAvatar({ nick }: { nick: string }) {
  const hue = [...nick].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  return (
    <span className="chat-avatar" style={{ background: `hsl(${hue} 55% 42%)` }} aria-hidden>
      {nick.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

/** The newest chat messages, floating over the picture for a few seconds each. Only messages that arrive while shown. */
function ChatFloats() {
  const chat = useRoom((s) => s.chat);
  const [floating, setFloating] = useState<Array<{ msg: ChatMsg; shownAt: number }>>([]);
  const lastId = useRef<string | null>(chat[chat.length - 1]?.id ?? null);

  useEffect(() => {
    const i = lastId.current ? chat.findIndex((m) => m.id === lastId.current) : chat.length - 1;
    const fresh = chat.slice(i + 1).filter((m) => !m.system);
    lastId.current = chat[chat.length - 1]?.id ?? lastId.current;
    if (!fresh.length) return;
    const now = Date.now();
    setFloating((cur) => [...cur, ...fresh.map((msg) => ({ msg, shownAt: now }))].slice(-FLOAT_MAX));
  }, [chat]);

  // take messages down once their time is up
  useEffect(() => {
    const t = window.setInterval(() => {
      const now = Date.now();
      setFloating((cur) => (cur.some((f) => now - f.shownAt >= FLOAT_MS) ? cur.filter((f) => now - f.shownAt < FLOAT_MS) : cur));
    }, 500);
    return () => window.clearInterval(t);
  }, []);

  if (floating.length === 0) return null;
  return (
    <div className="chat-floats" aria-live="polite">
      {floating.map(({ msg }) => (
        <div key={msg.id} className="chat-float">
          <ChatAvatar nick={msg.nick} />
          <span className="chat-float-text">
            <b>{msg.nick}</b>
            {msg.text.startsWith('[image] ') ? '📷 sent a picture' : msg.text}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Drawn over the picture while the player is fullscreen: the video chat in a column at the top right, and the
 * newest chat messages floating bottom left. (Fullscreen shows only the element it was asked for, so the chat
 * and the camera tiles, which live below the player, have to be drawn inside it.)
 */
export function FullscreenOverlay() {
  const syncTitle = useRoom((s) => s.sync.title);
  const live = useRoom((s) => s.stream.live);
  const title = syncTitle || (live ? 'Live stream' : '');
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    send({ t: 'chat', text: t });
    setText('');
  };
  return (
    <>
      {title && <div className="fs-title">{title}</div>}
      <div className="fs-calls">
        <CallGrid speakingFirst />
      </div>
      <ChatFloats />
      <form className="fs-chat" onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Say something…" maxLength={300} aria-label="Chat message" />
      </form>
    </>
  );
}
