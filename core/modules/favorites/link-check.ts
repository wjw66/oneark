import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { favoriteUrl, type FavoriteLinkCheck } from '../../../contracts/favorites';

const reserved = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) reserved.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) reserved.addSubnet(network, prefix, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address: string, family: number): boolean {
  if (family === 4) return isIP(address) === 4 && !reserved.check(address, 'ipv4');
  return isIP(address) === 6 && !address.includes('%') &&
    globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6');
}

function head(url: URL, address: string, family: number, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      agent: false, method: 'HEAD', signal, family,
      lookup: (_name, _options, callback) => callback(null, address, family),
    }, response => {
      resolve(response.statusCode ?? 0);
      response.destroy();
    });
    req.once('error', reject);
    req.end();
  });
}

export async function checkFavoriteLink(
  raw: string,
  resolveHost: typeof lookup = lookup,
  requestHead = head,
): Promise<FavoriteLinkCheck> {
  const checkedAt = new Date().toISOString();
  const unknown = { checkedAt, outcome: 'unknown' } as const;
  const controller = new AbortController();
  const url = new URL(favoriteUrl(raw));
  const name = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(name);
  if (url.port || (!family && (!name.includes('.') || /\.(local|localhost|internal|test|onion)\.?$/i.test(name)))) return unknown;
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const addresses = family ? [{ address: name, family }] : await Promise.race([
      resolveHost(name, { all: true }),
      new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('Timeout')), { once: true })),
    ]);
    if (!addresses.length || addresses.some(row => !publicAddress(row.address, row.family))) return unknown;
    const address = addresses[0];
    const status = await requestHead(url, address.address, address.family, controller.signal);
    if (status === 404 || status === 410) return { checkedAt, status, outcome: 'gone' };
    if (status >= 200 && status < 300) return { checkedAt, status, outcome: 'reachable' };
    return status >= 100 && status <= 599 ? { ...unknown, status } : unknown;
  } catch {
    return unknown;
  } finally {
    clearTimeout(timer);
  }
}
