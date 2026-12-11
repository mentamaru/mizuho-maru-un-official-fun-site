import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { isPublicAddress, savedThumbnailUrl } from './ogp';

/** Shared response cap for fixed external APIs. Never log response bodies/errors. */
export async function limitedText(response: Response, maxBytes = 256_000): Promise<string> {
  if (!response.ok || !response.body) throw new Error('source_unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('source_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString('utf8');
}

export type PublicPage = { url: string; text: string; contentType: string };
/** DNS is checked on every hop and the connection is pinned to that checked address. */
export async function fetchPublicPage(value: string, parentSignal?: AbortSignal): Promise<PublicPage> {
  const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(parentSignal ? [parentSignal] : [])]);
  let current = value;
  for (let hop = 0; hop < 4; hop++) {
    if (!savedThumbnailUrl(current)) throw new Error('unsafe_url');
    const url = new URL(current);
    if (url.port && url.port !== '443') throw new Error('unsafe_url');
    if (url.hostname === 'instagram.com' || url.hostname.endsWith('.instagram.com')) throw new Error('source_unavailable');
    signal.throwIfAborted();
    const hostname = url.hostname.replace(/^\[|\]$/gu, '');
    const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('source_timeout')), { once: true }))
    ]);
    if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) throw new Error('unsafe_url');
    const address = addresses[0];
    const result = await new Promise<{ status: number; location?: string; body: string; contentType: string }>((resolve, reject) => {
      const req = request(url, {
        signal, agent: false,
        headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': 'MizuhoMaruRadar/1.0 (+https://github.com/mentamaru/mizuho-maru-un-official-fun-site)' },
        lookup: (_host, options, callback) => {
          if (options.all) callback(null, [address]);
          else callback(null, address.address, address.family);
        }
      }, response => {
        const status = response.statusCode ?? 0;
        const contentType = response.headers['content-type'] ?? '';
        if (status >= 300 && status < 400) {
          response.destroy();
          resolve({ status, location: response.headers.location, body: '', contentType });
          return;
        }
        if (status !== 200 || !/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(contentType)) {
          response.destroy(); reject(new Error('source_unavailable')); return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 256_000) response.destroy(new Error('source_too_large'));
          else chunks.push(chunk);
        });
        response.on('error', () => reject(new Error('source_unavailable')));
        response.on('end', () => resolve({ status, body: Buffer.concat(chunks).toString('utf8'), contentType }));
      });
      req.on('error', () => reject(new Error('source_unavailable')));
      req.end();
    });
    if (result.status >= 300 && result.status < 400 && result.location) {
      current = new URL(result.location, current).href;
      continue;
    }
    if (result.status !== 200) throw new Error('source_unavailable');
    return { url: current, text: result.body, contentType: result.contentType };
  }
  throw new Error('redirect_limit');
}

export function htmlToText(html: string): string {
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, ' ')
    .replace(/<[^>]+>/gu, ' ').replace(/&(?:amp|lt|gt|quot|apos|nbsp);/gu, entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' })[entity] ?? entity)
    .replace(/\s+/gu, ' ').trim().slice(0, 24_000);
}
