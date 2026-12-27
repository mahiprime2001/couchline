// YouTube asks yt-dlp to prove it is not a bot ("Sign in to confirm you're not a bot"). A signed-in browser session
// answers that check, so yt-dlp can be given one of:
//   YTDLP_COOKIES_FROM_BROWSER=chrome     (or edge, firefox, ...): read the cookies of that browser on this computer
//   YTDLP_COOKIES=C:\path\cookies.txt     : a cookies file exported from the browser
// Set neither and yt-dlp works as before, which is fine until YouTube asks. Use a throwaway account for this: the
// cookies give whoever runs the server the same access as that account.

/** The yt-dlp options that carry the login, or none when it is not configured. */
export function ytdlpAuthArgs(): string[] {
  const file = process.env.YTDLP_COOKIES;
  if (file) return ['--cookies', file];
  const browser = process.env.YTDLP_COOKIES_FROM_BROWSER;
  if (browser) return ['--cookies-from-browser', browser];
  return [];
}

/** A plain sentence for yt-dlp's bot check, instead of its own error text. Null for anything else. */
export function botCheckHint(stderr: string): string | null {
  if (!/confirm you're not a bot|Sign in to confirm/i.test(stderr)) return null;
  return 'YouTube wants a sign-in check for this server. Set YTDLP_COOKIES_FROM_BROWSER (for example chrome) or YTDLP_COOKIES, then restart the server.';
}
