import { afterEach, expect, test, vi } from 'vitest';
import { OpenAiRadarAgentClient } from '../../src/lib/radar-agent-client';
import { loadResearchSources, loadRadarItems, radarItemsSchema, radarId } from '../../src/lib/radar';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({ readSource: vi.fn(), instagram: vi.fn() }));
vi.mock('../../src/lib/radar-tools', async original => ({ ...await original<typeof import('../../src/lib/radar-tools')>(), readSource: state.readSource, fetchInstagramPosts: state.instagram }));
const url = 'https://example.com/event';
const evidence = '東京都瑞穂町のみずほまるがえきにしふりまに登場。2026年12月20日に開催します。';
const article = { title: 'みずほまるが登場', summary: 'えきにしふりまにみずほまるが登場します。詳細は元情報をご確認ください。', category: 'event', tags: ['event'], date: '2026-12-20', dateType: 'event', startDate: '2026-12-20', endDate: null, source: { name: '主催者', url }, researchSources: [{ title: '元情報', url }] };
const response = (value: unknown) => ({ status: 'completed', output_text: JSON.stringify(value), output: [] });
const action = (tool: string, input: string) => response({ tool, input, reason: 'coverage' });
const final = response({ candidates: [{ article, relevant: true, quote: evidence, eventName: 'えきにしふりま' }] });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

test('real client orchestration sends tool observations into later AI decisions, then validates evidence', async () => {
  const log = vi.fn();
  const client = new OpenAiRadarAgentClient(loadResearchSources(), new Date('2026-12-09'), log, 'test-key');
  state.readSource.mockResolvedValue({ discoveries: [{ url, title: '元情報' }], documents: [{ url, text: evidence, method: 'web', publishedAt: null }] });
  const create = vi.spyOn(client.client.responses, 'create')
    .mockResolvedValueOnce(action('web_search', 'みずほまる') as never)
    .mockResolvedValueOnce({ ...response({}), output: [{ type: 'web_search_call', status: 'completed', action: { type: 'search', sources: [{ type: 'url', url }] } }] } as never)
    .mockResolvedValueOnce(action('read_source', url) as never)
    .mockResolvedValueOnce(action('finish', '') as never)
    .mockResolvedValueOnce(final as never);
  const result = await client.collect('調査');
  expect(JSON.parse(result.text).candidates[0]).toMatchObject({ ...article, eventName: 'えきにしふりま', provenance: { method: 'web', sourceUrl: url } });
  expect(result.sourceUrls).toEqual([url]);
  expect(JSON.parse(create.mock.calls[2][0].input as string).state.discoveries[0].url).toBe(url);
  expect(JSON.parse(create.mock.calls[3][0].input as string).state.documents[0].text).toBe(evidence);
  expect(create.mock.calls[1][0]).toMatchObject({ max_tool_calls: 1, max_output_tokens: 2000, store: false });
  expect(client.client.maxRetries).toBe(0);
  expect(client.client.timeout).toBe(60000);
  expect(JSON.stringify(log.mock.calls)).not.toContain(evidence);
});

test('Apify evidence is verified without falsely claiming a Web Search source', async () => {
  const client = new OpenAiRadarAgentClient(loadResearchSources(), new Date('2026-12-09'), vi.fn(), 'test-key');
  state.instagram.mockResolvedValue({ discoveries: [{ url, title: '投稿' }], documents: [{ url, text: evidence, method: 'instagram_apify', publishedAt: '2026-12-08T00:00:00Z', postId: '123' }] });
  const create = vi.spyOn(client.client.responses, 'create').mockResolvedValueOnce(action('instagram_posts', '') as never).mockResolvedValueOnce(action('finish', '') as never).mockResolvedValueOnce(final as never);
  const result = await client.collect('調査');
  expect(JSON.parse(result.text).candidates[0].provenance).toMatchObject({ method: 'instagram_apify', postId: '123' });
  expect(create.mock.calls.every(([request]) => !request.tools)).toBe(true);
  expect(state.instagram.mock.calls[0][0]).toEqual(expect.arrayContaining(['marumaru_mizuho', 'ekinishifurima', 'hamakiya_4649']));
});

test('forged model source metadata cannot authorize a read', async () => {
  const client = new OpenAiRadarAgentClient(loadResearchSources(), new Date(), vi.fn(), 'test-key');
  vi.spyOn(client.client.responses, 'create').mockResolvedValueOnce(action('web_search', 'みずほまる') as never).mockResolvedValueOnce({ ...response({}), output: [{ type: 'message', sources: [{ url }] }] } as never).mockResolvedValueOnce(action('read_source', url) as never).mockResolvedValueOnce(action('finish', '') as never);
  expect((await client.collect('調査')).text).toBe('{"candidates":[]}');
  expect(state.readSource).not.toHaveBeenCalled();
});

test('existing monthly JSON remains byte-for-byte unchanged and readable', () => {
  const path = 'data/radar/2026-12.json';
  const before = readFileSync(path, 'utf8');
  const loaded = loadRadarItems();
  expect(radarItemsSchema.safeParse(loaded).success).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(before);
});

test('distinct named events with otherwise identical fields receive distinct new IDs', () => {
  expect(radarId({ ...article, category: 'event', dateType: 'event', eventName: 'イベントA' })).not.toBe(radarId({ ...article, category: 'event', dateType: 'event', eventName: 'イベントB' }));
});
