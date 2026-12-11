import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

import { savedThumbnailUrl } from './ogp';
import { categories, radarTags } from './radar-tags';
import { toAbsoluteHttpUrl } from './url';

export { categories, radarTagLabels, radarTags } from './radar-tags';
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, '存在する暦日が必要です');
const tagsSchema = z.array(z.enum(radarTags)).min(1).max(radarTags.length).refine(tags => new Set(tags).size === tags.length, 'タグが重複しています');
const eventFields = { tags: tagsSchema, startDate: calendarDate.nullable(), endDate: calendarDate.nullable() };
const dateTypes = ['published', 'updated', 'event', 'sale', 'broadcast', 'other'] as const;
const nonEmpty = z.string().refine(value => !/[<>\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value), 'HTML・制御文字を含まない平文が必要です').trim().min(1);
// Validate raw input before Zod URL normalization can remove control characters.
const webUrl = z.string().max(2048).refine(value => toAbsoluteHttpUrl(value) !== null, '安全なhttp(s) URLが必要です').pipe(z.string().trim().url());

export const researchSourcesSchema = z.object({
  required: z.array(z.object({ name: nonEmpty.max(100), url: webUrl }).strict()).min(1).max(30),
  openWeb: z.object({ enabled: z.boolean() }).strict()
}).strict().superRefine((value, context) => {
  const urls = value.required.map(source => normalizeRadarUrl(source.url));
  if (new Set(urls).size !== urls.length) context.addIssue({ code: 'custom', message: '重点確認URLが重複しています' });
});

const sourceSchema = z.object({ name: nonEmpty.max(160), url: webUrl }).strict();
const researchSourceSchema = z.object({ title: nonEmpty.max(240), url: webUrl }).strict();
const radarFields = {
  title: nonEmpty.max(160),
  summary: nonEmpty.min(20).max(600),
  category: z.enum(categories),
  date: calendarDate.nullable(),
  tags: tagsSchema.optional(),
  startDate: calendarDate.nullable().optional(),
  endDate: calendarDate.nullable().optional(),
  dateType: z.enum(dateTypes),
  eventName: nonEmpty.min(3).max(120).optional(),
  provenance: z.object({
    method: z.enum(['web', 'google_news', 'instagram_apify']), sourceUrl: webUrl,
    discoveryUrl: webUrl.optional(), publishedAt: z.iso.datetime({ offset: true }).nullable(),
    postId: z.string().regex(/^\d{1,40}$/u).optional()
  }).strict().optional(),
  source: sourceSchema,
  researchSources: z.array(researchSourceSchema).min(1).max(10),
  thumbnailUrl: z.preprocess(savedThumbnailUrl, z.string().optional())
};
const validateRadarDates = (item: { category: string; tags?: string[]; startDate?: string | null; endDate?: string | null; date: string | null; dateType: string; researchSources: Array<{ url: string }> }, context: z.RefinementCtx) => {
  if (item.date && Number.isNaN(Date.parse(`${item.date}T00:00:00Z`))) context.addIssue({ code: 'custom', message: '不正な日付です', path: ['date'] });
  if (!item.date && item.dateType !== 'other') context.addIssue({ code: 'custom', message: '日付なしはdateType otherのみです', path: ['dateType'] });
  if (item.tags && (!item.tags.includes(item.category) || (item.tags.includes('other') && item.tags.length > 1))) context.addIssue({ code: 'custom', message: '主分類を含め、その他は単独で指定してください', path: ['tags'] });
  if (item.endDate && (!item.startDate || item.endDate < item.startDate)) context.addIssue({ code: 'custom', message: '開催期間が不正です', path: ['endDate'] });
  if (item.startDate !== undefined && item.dateType === 'event' && item.startDate !== item.date) context.addIssue({ code: 'custom', message: '開催日と開始日が一致しません', path: ['startDate'] });
  // Invalid URLs already have schema issues; refinements must not throw.
  const urls = item.researchSources.filter(source => toAbsoluteHttpUrl(source.url) !== null).map(source => normalizeRadarUrl(source.url));
  if (new Set(urls).size !== urls.length) context.addIssue({ code: 'custom', message: 'researchSources URLが重複しています' });
};
export const radarItemSchema = z.object({ id: z.string().regex(/^radar-[a-f0-9]{16}$/), discoveredAt: z.string().datetime({ offset: true }), ...radarFields }).strict().superRefine(validateRadarDates);
export const radarItemsSchema = z.array(radarItemSchema);
export const radarCandidateSchema = z.object({ ...radarFields, ...eventFields }).omit({ thumbnailUrl: true }).strict().superRefine(validateRadarDates);
export const radarCandidatesSchema = z.object({ candidates: z.array(radarCandidateSchema).max(20) }).strict();
export type RadarItem = z.infer<typeof radarItemSchema>;
export type ResearchSourcesConfig = z.infer<typeof researchSourcesSchema>;
export type RadarCandidate = z.infer<typeof radarCandidateSchema>;

export function normalizeRadarUrl(value: string): string {
  const normalized = toAbsoluteHttpUrl(value);
  if (!normalized) throw new Error(`Invalid URL: ${value}`);
  const parsed = new URL(normalized);
  if (parsed.username || parsed.password) throw new Error('Credential URL is not allowed');
  return parsed.toString();
}

export function radarFingerprint(item: Pick<RadarItem, 'title' | 'category' | 'date' | 'dateType' | 'source'>): string {
  const title = item.title.normalize('NFKC').toLocaleLowerCase('ja-JP').replace(/\s+/gu, ' ').trim();
  return createHash('sha256').update([normalizeRadarUrl(item.source.url), item.date ?? '', item.dateType, item.category, title].join('\0')).digest('hex');
}
export function radarId(item: Pick<RadarItem, 'title' | 'category' | 'date' | 'dateType' | 'source' | 'eventName'>): string {
  const fingerprint = radarFingerprint(item);
  const hash = item.eventName ? createHash('sha256').update(`${fingerprint}\0${item.eventName.normalize('NFKC')}`).digest('hex') : fingerprint;
  return `radar-${hash.slice(0, 16)}`;
}
export function sortRadarNewestFirst(items: RadarItem[]): RadarItem[] { return [...items].sort((a, b) => Date.parse(b.discoveredAt) - Date.parse(a.discoveredAt)); }
export function radarMonth(discoveredAt: string): string { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' }).format(new Date(discoveredAt)); }
export function loadResearchSources(path = 'data/research-sources.yml'): ResearchSourcesConfig { return researchSourcesSchema.parse(parse(readFileSync(resolve(process.cwd(), path), 'utf8'))); }
export function loadRadarItems(directory = 'data/radar'): RadarItem[] {
  const absolute = resolve(process.cwd(), directory); if (!existsSync(absolute)) return [];
  const items = readdirSync(absolute)
    .filter(name => /^\d{4}-\d{2}\.json$/u.test(name))
    .flatMap(name => radarItemsSchema.parse(JSON.parse(readFileSync(resolve(absolute, name), 'utf8'))));
  return sortRadarNewestFirst(items);
}
export function dedupeRadarCandidates(candidates: RadarCandidate[], existing: RadarItem[]): RadarCandidate[] {
  // Identity for duplicate detection excludes mutable classification; persisted IDs stay unchanged.
  const identity = (item: RadarCandidate | RadarItem) => radarFingerprint({ ...item, category: 'other' });
  const accepted: Array<RadarCandidate | RadarItem> = [...existing];
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s「」『』！!]/gu, '');
  const start = (item: RadarCandidate | RadarItem) => item.startDate ?? (item.dateType === 'event' ? item.date : null);
  return candidates.filter(candidate => {
    const fingerprint = identity(candidate);
    const name = candidate.eventName ? normalize(candidate.eventName) : null;
    const duplicateEvent = name && start(candidate) && accepted.some(item => start(item) === start(candidate) &&
      (item.eventName ? normalize(item.eventName) === name : normalize(item.title).includes(name)));
    const duplicateFingerprint = accepted.some(item => identity(item) === fingerprint && !(candidate.eventName && item.eventName && normalize(item.eventName) !== name));
    if (duplicateFingerprint || duplicateEvent) return false;
    accepted.push(candidate); return true;
  });
}
export function buildPrompt(template: string, values: Record<'START_DATE' | 'END_DATE' | 'REQUIRED_SOURCES' | 'EXISTING_ITEMS', string>): string {
  const variable = /\{\{(START_DATE|END_DATE|REQUIRED_SOURCES|EXISTING_ITEMS)\}\}/gu;
  // Check the trusted template before inserting untrusted article text.
  // Replacement data is never interpreted as another template.
  if (/\{\{[^}]+\}\}/u.test(template.replace(variable, ''))) throw new Error('未置換のプロンプト変数があります');
  return template.replace(variable, (_, key: keyof typeof values) => values[key]);
}
