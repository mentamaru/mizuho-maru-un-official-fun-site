import { z } from 'zod';
import { XMLValidator } from 'fast-xml-parser';
import { parseRss } from './rss';
import { fetchPublicPage, htmlToText, limitedText } from './radar-http';
import { normalizeRadarUrl } from './radar';

export type Discovery = { url: string; title: string; publisher?: string; publishedAt?: string | null };
export type EvidenceDocument = { url: string; text: string; method: 'web' | 'google_news' | 'instagram_apify'; publishedAt: string | null; discoveryUrl?: string; postId?: string };
export type ToolResult = { discoveries: Discovery[]; documents: EvidenceDocument[]; status?: 'ok' | 'unavailable' | 'partial'; rejected?: number };
export type ToolAction = { tool: 'web_search' | 'google_news' | 'instagram_posts' | 'read_source' | 'finish'; input: string; reason: 'initial' | 'coverage' | 'verify' | 'insufficient' | 'complete' };

export function parseGoogleNews(xml: string): Discovery[] {
  if (Buffer.byteLength(xml) > 256_000 || /<!DOCTYPE|<!ENTITY/iu.test(xml) || XMLValidator.validate(xml) !== true) throw new Error('invalid_feed');
  return parseRss(xml).slice(0, 15).map(item => ({
    url: item.link, title: item.title.slice(0, 240), publisher: item.publisher ?? '',
    publishedAt: typeof item.publishedAt === 'string' && Number.isFinite(Date.parse(item.publishedAt)) ? new Date(item.publishedAt).toISOString() : null
  })).filter(item => {
    const url = new URL(item.url);
    return url.protocol === 'https:' && url.hostname === 'news.google.com' && /^\/(rss\/)?articles\//u.test(url.pathname);
  });
}

export async function searchGoogleNews(query: string, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<ToolResult> {
  const url = new URL('https://news.google.com/rss/search');
  url.search = new URLSearchParams({ q: query, hl: 'ja', gl: 'JP', ceid: 'JP:ja' }).toString();
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]), headers: { Accept: 'application/rss+xml,application/xml' } });
  return { discoveries: parseGoogleNews(await limitedText(response)), documents: [] };
}

export function instagramAccount(url: string): string | null {
  try {
    const parsed = new URL(normalizeRadarUrl(url));
    const match = /^\/([a-zA-Z0-9_.]{1,30})\/?$/u.exec(parsed.pathname);
    return parsed.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(parsed.hostname) && !parsed.port && match && !['p', 'reel', 'reels', 'explore', 'stories'].includes(match[1]) ? match[1].toLowerCase() : null;
  } catch { return null; }
}

const postSchema = z.object({
  id: z.string().regex(/^\d{1,40}$/u), shortCode: z.string().regex(/^[\w-]{1,80}$/u),
  url: z.string().max(2048), ownerUsername: z.string().max(30), caption: z.string().max(20_000), timestamp: z.iso.datetime({ offset: true })
});
export function parseInstagramPosts(raw: unknown, accounts: string[], now: Date, limit: number): ToolResult {
  if (!Array.isArray(raw) || raw.length > 400) throw new Error('invalid_dataset');
  const documents: EvidenceDocument[] = [];
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  let rejected = 0;
  for (const row of raw) {
    const parsed = postSchema.safeParse(row);
    if (!parsed.success) { rejected++; continue; }
    const post = parsed.data;
    const owner = post.ownerUsername.toLowerCase();
    let url: URL;
    try { url = new URL(normalizeRadarUrl(post.url)); } catch { rejected++; continue; }
    const match = /^\/(p|reel)\/([\w-]+)\/?$/u.exec(url.pathname);
    const age = now.getTime() - Date.parse(post.timestamp);
    if (!accounts.includes(owner) || url.protocol !== 'https:' || !['www.instagram.com', 'instagram.com'].includes(url.hostname) || url.port || !match || match[2] !== post.shortCode || !post.caption.trim() || age < 0 || age > 30 * 86400_000) { rejected++; continue; }
    if (seen.has(post.id) || (counts.get(owner) ?? 0) >= limit) continue;
    seen.add(post.id); counts.set(owner, (counts.get(owner) ?? 0) + 1);
    documents.push({ url: post.url, text: post.caption, method: 'instagram_apify', publishedAt: post.timestamp, postId: post.id });
  }
  return { documents, discoveries: documents.map(doc => ({ url: doc.url, title: 'Instagram公開投稿', publishedAt: doc.publishedAt })), status: rejected ? 'partial' : 'ok', rejected };
}

export type InstagramOptions = { token?: string; enabled?: boolean; fetcher?: typeof fetch; now?: Date; resultsLimit?: number; maxChargeUsd?: number; signal?: AbortSignal };
const runSchema = z.object({ data: z.object({ id: z.string().regex(/^[\w]+$/u), defaultDatasetId: z.string().regex(/^[\w]+$/u), status: z.string() }) });
export async function fetchInstagramPosts(accounts: string[], options: InstagramOptions = {}): Promise<ToolResult> {
  const token = options.token ?? process.env.APIFY_API_TOKEN;
  const enabled = options.enabled ?? process.env.APIFY_INSTAGRAM_ENABLED === 'true';
  if (!token || !enabled || !accounts.length) return { discoveries: [], documents: [], status: 'unavailable' };
  const usernames = [...new Set(accounts.map(account => account.toLowerCase()))];
  if (usernames.length > 20 || usernames.some(account => !/^[a-z0-9_.]{1,30}$/u.test(account))) throw new Error('invalid_accounts');
  const limit = options.resultsLimit ?? 5;
  const charge = options.maxChargeUsd ?? 0.10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isFinite(charge) || charge <= 0 || charge > 1) throw new Error('invalid_apify_limits');
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetcher(`https://api.apify.com/v2/${path}`, { ...init, headers, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(65_000), ...(options.signal ? [options.signal] : [])]) });
    return JSON.parse(await limitedText(response));
  };
  let runId: string | undefined;
  try {
    const query = new URLSearchParams({ timeout: '120', waitForFinish: '60', maxTotalChargeUsd: String(charge), memory: '256' });
    let run = runSchema.parse(await call(`actors/apify~instagram-post-scraper/runs?${query}`, {
      method: 'POST', body: JSON.stringify({ username: usernames, resultsLimit: limit, onlyPostsNewerThan: new Date(now.getTime() - 30 * 86400_000).toISOString(), skipPinnedPosts: false, dataDetailLevel: 'basicData' })
    })).data;
    runId = run.id;
    if (['READY', 'RUNNING'].includes(run.status)) run = runSchema.parse(await call(`actor-runs/${run.id}?waitForFinish=60`)).data;
    if (run.status !== 'SUCCEEDED') throw new Error('apify_incomplete');
    const fields = 'id,shortCode,url,ownerUsername,caption,timestamp';
    const raw = await call(`datasets/${run.defaultDatasetId}/items?format=json&limit=${usernames.length * limit}&fields=${fields}`);
    return parseInstagramPosts(raw, usernames, now, limit);
  } catch {
    // Never retry a paid POST: a lost response may still have started a run.
    // Server timeout and charge cap also apply if the run ID could not be received.
    if (runId) {
      try { await fetcher(`https://api.apify.com/v2/actor-runs/${runId}/abort`, { method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(5_000) }); } catch { /* server timeout remains */ }
    }
    return { discoveries: [], documents: [], status: 'unavailable' };
  }
}

export async function readSource(url: string, pageFetcher = fetchPublicPage, signal?: AbortSignal): Promise<ToolResult> {
  const host = new URL(url).hostname;
  // Do not scrape Instagram pages directly, even if Apify was unavailable.
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) return { discoveries: [], documents: [], status: 'unavailable' };
  const page = await pageFetcher(url, signal);
  const finalHost = new URL(page.url).hostname;
  if (finalHost === 'news.google.com' || finalHost === 'instagram.com' || finalHost.endsWith('.instagram.com')) return { discoveries: [], documents: [], status: 'unavailable' };
  const text = htmlToText(page.text);
  if (!text) return { discoveries: [], documents: [], status: 'unavailable' };
  const document: EvidenceDocument = { url: page.url, text, method: host === 'news.google.com' ? 'google_news' : 'web', publishedAt: null, ...(page.url !== url ? { discoveryUrl: url } : {}) };
  return { discoveries: [{ url: page.url, title: '元情報' }], documents: [document] };
}
