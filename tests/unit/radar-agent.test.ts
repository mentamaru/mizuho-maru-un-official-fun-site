import { expect, test, vi } from 'vitest';
import { runRadarAgent, verifyAgentCandidates } from '../../src/lib/radar-agent';
import { parseGoogleNews, fetchInstagramPosts } from '../../src/lib/radar-tools';
import { dedupeRadarCandidates, type RadarCandidate } from '../../src/lib/radar';

const url = 'https://example.com/event';
const text = '東京都瑞穂町のみずほまるが、えきにしふりまに2026年12月20日登場します。';
const candidate: RadarCandidate = { title: 'みずほまるが登場', summary: 'えきにしふりまにみずほまるが登場します。詳しくは元情報をご確認ください。', category: 'event', tags: ['event'], date: '2026-12-20', dateType: 'event', startDate: '2026-12-20', endDate: null, source: { name: '主催者', url }, researchSources: [{ title: '告知', url }] };
const document = { url, text, method: 'web' as const, publishedAt: null };
const final = { candidates: [{ article: candidate, relevant: true, quote: text, eventName: 'えきにしふりま' }] };
const action = (tool: string, input: string) => ({ tool, input, reason: 'coverage' });

test('Google RSS keeps publisher, publication time and aggregator URL distinct', () => {
  const rows = parseGoogleNews('<rss><channel><item><title>みずほまる登場</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Wed, 09 Dec 2026 01:00:00 GMT</pubDate><source url="https://example.com">地域新聞</source></item></channel></rss>');
  expect(rows).toEqual([{ url: 'https://news.google.com/rss/articles/abc', title: 'みずほまる登場', publisher: '地域新聞', publishedAt: '2026-12-09T01:00:00.000Z' }]);
});

test('AI observes failure and chooses another tool, then stops', async () => {
  const decide = vi.fn().mockResolvedValueOnce(action('google_news', 'みずほまる')).mockResolvedValueOnce(action('web_search', 'えきにしふりま')).mockResolvedValueOnce(action('finish', ''));
  const execute = vi.fn().mockRejectedValueOnce(new Error('SECRET')).mockResolvedValueOnce({ discoveries: [{ url, title: '告知' }], documents: [] });
  const log = vi.fn();
  const result = await runRadarAgent({ decide, execute, log }, { maxTools: 10 });
  expect(result.reason).toBe('complete');
  expect(execute).toHaveBeenCalledTimes(2);
  expect(decide.mock.calls[1][0].history[0].status).toBe('failed');
  expect(decide.mock.calls[2][0].discoveries[0].url).toBe(url);
  expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
});

test('tool and decision budgets stop repetition and infinite loops', async () => {
  const execute = vi.fn().mockResolvedValue({ discoveries: [], documents: [] });
  const decide = vi.fn().mockResolvedValue(action('web_search', ' みずほまる  '));
  const result = await runRadarAgent({ decide, execute, log: vi.fn() }, { maxTools: 2 });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(result.reason).toBe('decision_limit');
  expect(decide.mock.calls.length).toBeLessThanOrEqual(12);
  let n = 0;
  const limited = await runRadarAgent({ decide: async () => action('web_search', `みずほまる ${n++}`), execute, log: vi.fn() }, { maxTools: 2 });
  expect(limited.reason).toBe('tool_limit');
  expect(limited.operations).toBe(2);
});

test('arbitrary URLs cannot be read without prior discovery', async () => {
  const execute = vi.fn();
  const result = await runRadarAgent({ decide: async () => action('read_source', 'https://127.0.0.1/'), execute, log: vi.fn() }, { maxTools: 2 });
  expect(execute).not.toHaveBeenCalled();
  expect(result.documents).toEqual([]);
});

test('publishes only schema-valid candidates grounded in fetched source text', () => {
  const reject = vi.fn();
  expect(verifyAgentCandidates(JSON.stringify(final), [document], reject)[0]).toMatchObject({ ...candidate, eventName: 'えきにしふりま' });
  expect(verifyAgentCandidates(JSON.stringify(final), [], reject)).toEqual([]);
  expect(verifyAgentCandidates(JSON.stringify(final), [{ ...document, text: '瑞穂丸という船です' }], reject)).toEqual([]);
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [{ ...final.candidates[0], relevant: false }] }), [document], reject)).toEqual([]);
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [{ ...final.candidates[0], article: { ...candidate, title: '<script>bad</script>' } }] }), [document], reject)).toEqual([]);
});

test.each(['みずほまるごとマルシェ', 'えきにしふりま', '駿河台大学の関連イベント'])('indirect discovery is not evidence of character identity: %s', name => {
  const item = { ...final.candidates[0], quote: `${name}を開催します。`, eventName: name };
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [item] }), [{ ...document, text: item.quote }], vi.fn())).toEqual([]);
});

test('Apify missing credentials makes no network call', async () => {
  const fetcher = vi.fn();
  const result = await fetchInstagramPosts(['marumaru_mizuho'], { token: '', fetcher });
  expect(result.status).toBe('unavailable');
  expect(fetcher).not.toHaveBeenCalled();
});

test('confirmed event name deduplicates paraphrases but preserves independent events', () => {
  const original = { ...candidate, eventName: 'えきにしふりま', id: 'radar-1234567890abcdef', discoveredAt: '2026-12-09T00:00:00Z' };
  expect(dedupeRadarCandidates([{ ...candidate, title: 'フリマでみずほまるに会おう', eventName: 'えきにしふりま' }], [original])).toEqual([]);
  expect(dedupeRadarCandidates([{ ...candidate, eventName: '別のイベント' }], [original])).toHaveLength(1);
  expect(dedupeRadarCandidates([{ ...candidate, eventName: 'えきにしふりま', date: '2026-12-21', startDate: '2026-12-21' }], [original])).toHaveLength(1);
});

test('Instagram failure can be followed by a public Web search chosen by AI', async () => {
  const decide = vi.fn().mockResolvedValueOnce(action('instagram_posts', '')).mockResolvedValueOnce(action('web_search', 'site:instagram.com えきにしふりま')).mockResolvedValueOnce(action('finish', ''));
  const execute = vi.fn().mockResolvedValueOnce({ status: 'unavailable', discoveries: [], documents: [] }).mockResolvedValueOnce({ discoveries: [{ url: 'https://www.instagram.com/p/abc/', title: '投稿' }], documents: [] });
  const result = await runRadarAgent({ decide, execute, log: vi.fn() });
  expect(decide.mock.calls[1][0].history[0].status).toBe('unavailable');
  expect(result.discoveries[0].url).toContain('/p/abc/');
  expect(result.documents).toEqual([]);
});

test('time budget stops before another operation', async () => {
  let clock = 0;
  const execute = vi.fn();
  const result = await runRadarAgent({ decide: async () => { clock = 100; return action('web_search', 'みずほまる'); }, execute, log: vi.fn() }, { now: () => clock, maxDurationMs: 50 });
  expect(result.reason).toBe('time_limit');
  expect(execute).not.toHaveBeenCalled();
});

test('malformed planner output is stopped without exposing response data', async () => {
  const log = vi.fn();
  const result = await runRadarAgent({ decide: async () => ({ tool: 'shell', input: 'SECRET' }), execute: vi.fn(), log });
  expect(result.reason).toBe('planner_failed');
  expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET');
});

test('invented dates and model-supplied provenance are rejected', () => {
  const reject = vi.fn();
  const invented = { ...candidate, date: '2027-01-01', startDate: '2027-01-01' };
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [{ ...final.candidates[0], article: invented }] }), [document], reject)).toEqual([]);
  const forged = { ...candidate, eventName: '別の出来事' };
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [{ ...final.candidates[0], article: forged, eventName: null }] }), [document], reject)).toEqual([]);
});

test.each(['みずほまるごとマルシェ', 'えきにしふりま', '駿河台大学の関連イベント'])('primary text can confirm character involvement for %s', name => {
  const quote = `東京都瑞穂町のみずほまるが${name}に登場します。2026年12月20日開催です。`;
  const item = { ...final.candidates[0], quote, eventName: name };
  expect(verifyAgentCandidates(JSON.stringify({ candidates: [item] }), [{ ...document, text: quote }], vi.fn())).toHaveLength(1);
});
