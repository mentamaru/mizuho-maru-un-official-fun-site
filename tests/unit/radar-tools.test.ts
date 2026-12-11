import { expect, test, vi } from 'vitest';
import { fetchInstagramPosts, parseInstagramPosts, parseGoogleNews, searchGoogleNews, readSource, instagramAccount } from '../../src/lib/radar-tools';
import { limitedText, fetchPublicPage } from '../../src/lib/radar-http';
import { queryForLog, safeSearchQuery } from '../../src/lib/radar-agent';

const now = new Date('2026-12-09T00:00:00Z');
const post = { id: '123', shortCode: 'Abc', url: 'https://www.instagram.com/p/Abc/', ownerUsername: 'ekinishifurima', caption: 'みずほまるが登場します。', timestamp: '2026-12-08T00:00:00Z' };
const accounts = ['ekinishifurima'];
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

test('Apify uses fixed actor, authorization header, explicit result, time and charge caps', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({ data: { id: 'run123', defaultDatasetId: 'data123', status: 'SUCCEEDED' } })).mockResolvedValueOnce(json([post]));
  const result = await fetchInstagramPosts(accounts, { token: 'TEST_SECRET', enabled: true, fetcher, now });
  expect(result.documents).toEqual([{ url: post.url, text: post.caption, method: 'instagram_apify', publishedAt: post.timestamp, postId: post.id }]);
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toContain('https://api.apify.com/v2/actors/apify~instagram-post-scraper/runs?');
  expect(url).toContain('timeout=120');
  expect(url).toContain('maxTotalChargeUsd=0.1');
  expect(url).not.toContain('TEST_SECRET');
  expect(init.headers.Authorization).toBe('Bearer TEST_SECRET');
  expect(init.redirect).toBe('error');
  expect(JSON.parse(init.body)).toMatchObject({ username: accounts, resultsLimit: 5, dataDetailLevel: 'basicData' });
  expect(fetcher.mock.calls[1][0]).toContain('fields=id,shortCode,url,ownerUsername,caption,timestamp');
});

test('Apify polls a running job once, and aborts unfinished work without restarting it', async () => {
  const run = { data: { id: 'run123', defaultDatasetId: 'data123', status: 'RUNNING' } };
  const fetcher = vi.fn().mockResolvedValueOnce(json(run)).mockResolvedValueOnce(json(run)).mockResolvedValueOnce(json({}));
  const result = await fetchInstagramPosts(accounts, { token: 'secret', enabled: true, fetcher, now });
  expect(result.status).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[2][0]).toBe('https://api.apify.com/v2/actor-runs/run123/abort');
});

test('a timed-out paid request is not retried', async () => {
  const fetcher = vi.fn().mockRejectedValue(new Error('timeout SECRET'));
  expect((await fetchInstagramPosts(accounts, { token: 'secret', enabled: true, fetcher, now })).status).toBe('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('post parser rejects mismatched owner, forged permalink, stale data and error rows', () => {
  const raw = [post, post, { error: 'private' }, { ...post, id: '124', ownerUsername: 'other' }, { ...post, id: '125', url: 'https://evil.example/p/Abc/' }, { ...post, id: '126', shortCode: 'Other' }, { ...post, id: '127', timestamp: '2020-01-01T00:00:00Z' }];
  const result = parseInstagramPosts(raw, accounts, now, 5);
  expect(result.documents).toHaveLength(1);
  expect(result.rejected).toBe(5);
  expect(result.status).toBe('partial');
});

test('API data without hashtags is available and extra personal fields are discarded', () => {
  const result = parseInstagramPosts([{ ...post, caption: '箱根ケ崎駅西口で開催します。', comments: ['PRIVATE'], ownerFullName: 'PRIVATE' }], accounts, now, 5);
  expect(result.documents[0].text).toBe('箱根ケ崎駅西口で開催します。');
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
});

test.each(['<rss>', '<!DOCTYPE rss><rss/>', '<!ENTITY a "x"><rss/>'])('malformed or DTD feeds fail safely', xml => {
  expect(() => parseGoogleNews(xml)).toThrow();
});

test('news search supports distinct queries without accepting arbitrary endpoints', async () => {
  const fetcher = vi.fn().mockImplementation(async () => new Response('<rss><channel/></rss>'));
  await searchGoogleNews('みずほまる', fetcher);
  await searchGoogleNews('瑞穂町 キャラクター イベント', fetcher);
  expect(fetcher.mock.calls.map(([value]) => value.searchParams.get('q'))).toEqual(['みずほまる', '瑞穂町 キャラクター イベント']);
  expect(fetcher.mock.calls.every(([value, init]) => value.origin === 'https://news.google.com' && init.redirect === 'error')).toBe(true);
});

test('Google redirect retains provenance and unresolved aggregator is never evidence', async () => {
  const google = 'https://news.google.com/rss/articles/abc';
  const original = 'https://example.com/news';
  const result = await readSource(google, async () => ({ url: original, text: '<p>みずほまるのイベントです。</p>', contentType: 'text/html' }));
  expect(result.documents[0]).toMatchObject({ url: original, discoveryUrl: google, method: 'google_news' });
  expect((await readSource(google, async () => ({ url: google, text: 'aggregator', contentType: 'text/html' }))).documents).toEqual([]);
});

test('Instagram direct fetch is unavailable even for a known URL', async () => {
  const fetcher = vi.fn();
  expect((await readSource(post.url, fetcher)).status).toBe('unavailable');
  expect(fetcher).not.toHaveBeenCalled();
});

test.each(['http://example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://10.0.0.1/', 'https://user:pass@example.com/', 'https://example.com:8443/'])('rejects unsafe page URL before making a request: %s', async url => {
  await expect(fetchPublicPage(url)).rejects.toThrow('unsafe_url');
});

test('bounded API reader rejects oversized responses and failed statuses', async () => {
  await expect(limitedText(new Response('a'.repeat(101)), 100)).rejects.toThrow('source_too_large');
  await expect(limitedText(new Response('SECRET', { status: 500 }))).rejects.toThrow('source_unavailable');
});

test('account extraction accepts profiles only', () => {
  expect(instagramAccount('https://www.instagram.com/marumaru_mizuho/')).toBe('marumaru_mizuho');
  for (const url of [post.url, 'https://instagram.com.evil.example/name/', 'https://instagram.com/explore/', 'https://user:pass@instagram.com/name/']) expect(instagramAccount(url)).toBeNull();
});

test('query logging redacts arbitrary personal text; secret-like queries cannot execute', () => {
  expect(queryForLog('瑞穂町 みずほまる')).toBe('瑞穂町 みずほまる');
  expect(queryForLog('PRIVATE_NAME')).toBe('[redacted]');
  for (const query of ['secret=abc', 'user@example.com', 'https://example.com/?token=abc', 'line\nbreak']) expect(safeSearchQuery(query)).toBe(false);
});

test('a source redirect into Instagram is not accepted as a fetched Web document', async () => {
  const result = await readSource('https://example.com/redirect', async () => ({ url: post.url, text: 'みずほまるが登場します', contentType: 'text/html' }));
  expect(result.documents).toEqual([]);
});
