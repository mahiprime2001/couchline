import { useEffect, useState } from 'react';
import { useCall } from './call';

/** the share of the video's volume kept while someone talks, so their voice comes through */
export const TALKING_VOLUME = 0.3;

/**
 * True while anyone (you included) is talking in voice. It stays true for a moment after they stop, so the
 * video's volume does not jump back up between words.
 */
export function useTalking(): boolean {
  const talking = useCall((s) => Object.values(s.speaking).some(Boolean));
  const [held, setHeld] = useState(talking);
  useEffect(() => {
    if (talking) {
      setHeld(true);
      return;
    }
    const t = window.setTimeout(() => setHeld(false), 1500);
    return () => window.clearTimeout(t);
  }, [talking]);
  return talking || held;
}
