// Keeps pasted links away from private addresses. yt-dlp opens whatever it is given, so without this a visitor could
// make the server read pages only it can reach: a router, another service on the same machine, a cloud provider's
// metadata address. Checking the link alone is not enough (a public page can redirect to a private one), so yt-dlp
// also goes through a small proxy on this computer that refuses private addresses on every connection it makes.
//   ALLOW_PRIVATE_LINKS=1 turns this off, for playing videos from another device on your own network.
import { lookup, type LookupAddress } from 'node:dns';
import { createServer, get as httpGet, request } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList, connect, isIP, type AddressInfo, type LookupFunction } from 'node:net';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
// ::ffff:a.b.c.d is not listed: BlockList already checks those against the IPv4 rules above
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, bits, 'ipv6');

export const PRIVATE_LINK = 'That link points to a private address, which this server does not open.';

const allowPrivate = (): boolean => process.env.ALLOW_PRIVATE_LINKS === '1';
const isPrivate = (ip: string): boolean => blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
const bare = (host: string): string => host.replace(/^\[|\]$/g, '');

/** A DNS lookup that only ever answers with public addresses, so what was checked is also what gets connected to. */
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (err, found) => {
    if (err) return done(err, '', 0);
    const ok = (found as LookupAddress[]).filter((a) => !isPrivate(a.address));
    if (!ok.length) return done(new Error(PRIVATE_LINK), '', 0);
    if (options.all) done(null, ok);
    else done(null, ok[0]!.address, ok[0]!.family);
  });
};

/** Node skips the lookup for a host that is already an address, so those are checked here. */
const isPrivateLiteral = (host: string): boolean => isIP(host) !== 0 && isPrivate(host);

/** Rejects a link whose host is a private address. A host that cannot be found passes: yt-dlp explains that better. */
export async function assertPublicLink(link: string): Promise<void> {
  if (allowPrivate()) return;
  let host: string;
  try {
    host = bare(new URL(link).hostname);
  } catch {
    throw new Error('That is not a valid link.');
  }
  if (isPrivateLiteral(host)) throw new Error(PRIVATE_LINK);
  await new Promise<void>((resolve, reject) => {
    publicLookup(host, { all: true }, (err) => (err?.message === PRIVATE_LINK ? reject(err) : resolve()));
  });
}

/**
 * How long to wait for one address before trying one of the other kind (IPv6 or IPv4). Node's own 0.25 s is so short
 * that a busy moment can switch kinds between two connections, and YouTube only serves a video to the address that
 * asked for its link.
 */
const autoSelectFamilyAttemptTimeout = 2000;

let proxyUrl: string | null = null;

/** The yt-dlp options that send its traffic through the guard. */
export function guardArgs(): string[] {
  if (allowPrivate()) return [];
  if (!proxyUrl) throw new Error('The link guard is not running.'); // never fetch unguarded by accident
  return ['--proxy', proxyUrl];
}

/** Starts the proxy, reachable from this computer only. */
export async function startLinkGuard(): Promise<string> {
  const server = createServer((req, res) => {
    // plain http: the whole address is in the request line
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      return void res.writeHead(400).end();
    }
    const host = bare(url.hostname);
    if (url.protocol !== 'http:' || isPrivateLiteral(host)) return void res.writeHead(403).end();
    const { 'proxy-connection': _dropped, ...headers } = req.headers;
    const out = request(
      { host, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: { ...headers, host: url.host }, lookup: publicLookup },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.on('error', () => res.destroy());
        answer.pipe(res);
      },
    );
    out.on('error', (e) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(e.message === PRIVATE_LINK ? 403 : 502).end();
    });
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  // https: a tunnel to host:port, encrypted end to end
  server.on('connect', (req, client, head) => {
    const refuse = (status: string): void => void client.end(`HTTP/1.1 ${status}\r\n\r\n`);
    client.on('error', () => undefined);
    const m = (req.url ?? '').match(/^(.+):(\d{1,5})$/);
    const port = Number(m?.[2]);
    if (!m || port < 1 || port > 65535) return refuse('400 Bad Request');
    const host = bare(m[1]!);
    if (isPrivateLiteral(host)) return refuse('403 Forbidden');
    let open = false;
    const out = connect({ host, port, lookup: publicLookup, autoSelectFamilyAttemptTimeout }, () => {
      open = true;
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) out.write(head);
      out.pipe(client);
      client.pipe(out);
    });
    out.on('error', (e) => (open ? client.destroy() : refuse(e.message === PRIVATE_LINK ? '403 Forbidden' : '502 Bad Gateway')));
    out.on('close', () => client.destroy());
    client.on('close', () => out.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  proxyUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return proxyUrl;
}

/** Downloads a small file (a .torrent) with the same protection, following up to 5 redirects. */
export async function fetchPublic(link: string, maxBytes: number, hops = 5): Promise<Buffer> {
  const url = new URL(link);
  if (!/^https?:$/.test(url.protocol)) throw new Error('That is not a web address.');
  if (!allowPrivate() && isPrivateLiteral(bare(url.hostname))) throw new Error(PRIVATE_LINK);
  const next = await new Promise<Buffer | string>((resolve, reject) => {
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    const req = get(url, { ...(allowPrivate() ? {} : { lookup: publicLookup }), signal: AbortSignal.timeout(30_000) }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve(res.headers.location);
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`The site answered ${status}.`));
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) req.destroy(new Error('That file is too big to be a torrent file.'));
        else parts.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(parts)));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
  if (typeof next !== 'string') return next;
  if (hops <= 0) throw new Error('That link redirects too many times.');
  return fetchPublic(new URL(next, url).href, maxBytes, hops - 1);
}
