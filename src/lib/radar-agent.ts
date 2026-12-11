import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseVerifiedCandidates } from './radar-collector';
import { normalizeRadarUrl, type RadarCandidate } from './radar';
import { type Discovery, type EvidenceDocument, type ToolAction, type ToolResult } from './radar-tools';

export type AgentLog = (entry: Record<string, unknown>) => void;
export type AgentState = {
  history: Array<{ tool: string; input: string; status: string; found: number }>;
  discoveries: Discovery[];
  documents: EvidenceDocument[];
  operations: number;
  remaining: number;
};
export interface RadarPlanner { decide(state: AgentState, signal?: AbortSignal): Promise<unknown> }
export interface RadarTool { name: Exclude<ToolAction['tool'], 'finish'>; execute(input: string, signal?: AbortSignal): Promise<ToolResult> }
export interface RadarExecutor { execute(action: ToolAction, signal?: AbortSignal): Promise<ToolResult> }

/** Composition keeps new providers independent of planning and publication. */
export class RadarToolRegistry implements RadarExecutor {
  private readonly tools: Map<string, RadarTool>;
  constructor(tools: RadarTool[]) {
    this.tools = new Map(tools.map(tool => [tool.name, tool]));
    if (this.tools.size !== tools.length) throw new Error('duplicate_tool');
  }
  async execute(action: ToolAction, signal?: AbortSignal): Promise<ToolResult> {
    const tool = this.tools.get(action.tool);
    if (!tool) throw new Error('unknown_tool');
    return tool.execute(action.input, signal);
  }
}
const actionSchema = z.object({
  tool: z.enum(['web_search', 'google_news', 'instagram_posts', 'read_source', 'finish']),
  input: z.string().max(2048), reason: z.enum(['initial', 'coverage', 'verify', 'insufficient', 'complete'])
}).strict();
export type AgentOptions = { maxTools?: number; now?: () => number; maxDurationMs?: number };
export type AgentResult = AgentState & { reason: 'complete' | 'tool_limit' | 'decision_limit' | 'time_limit' | 'planner_failed' };

/** Queries are public search terms, never raw retrieved text. Unsafe values are rejected. */
export function safeSearchQuery(value: string): boolean {
  return value.length > 0 && value.length <= 180 && !/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>@=]/u.test(value) && !/https?:|bearer|token|secret|password|api.?key|sk-[a-z0-9]|\d{3}[- ]\d{3,4}[- ]\d{4}/iu.test(value);
}
export function queryForLog(value: string): string {
  // Only log terms from the public topic vocabulary. Unknown names may be personal data.
  const vocabulary = /^(?:みずほまるごとマルシェ|みずほまる|瑞穂町|東京都|キャラクター|マスコット|イベント|出演|グッズ|販売|箱根ケ崎駅西口|フリマ|えきにしふりま|産業まつり|駿河台大学|はまきや|marumaru_mizuho|ekinishifurima|hamakiya_4649|site:instagram\.com|[#\s\d年月日])+$/u;
  return vocabulary.test(value) ? value : '[redacted]';
}
export class RadarAgent {
  constructor(private readonly planner: RadarPlanner, private readonly executor: RadarExecutor, private readonly log: AgentLog) {}
  async run(options: AgentOptions = {}): Promise<AgentResult> {
    const maxTools = options.maxTools ?? 10;
    if (!Number.isInteger(maxTools) || maxTools < 1 || maxTools > 10) throw new Error('invalid_tool_limit');
    const now = options.now ?? Date.now;
    const started = now();
    const signal = AbortSignal.timeout(options.maxDurationMs ?? 480_000);
    const state: AgentState = { history: [], discoveries: [], documents: [], operations: 0, remaining: maxTools };
    const seen = new Set<string>();
    let reason: AgentResult['reason'] = 'decision_limit';
    for (let step = 0; step < 12; step++) {
      if (now() - started >= (options.maxDurationMs ?? 480_000)) { reason = 'time_limit'; break; }
      if (state.operations >= maxTools) { reason = 'tool_limit'; break; }
      let action: ToolAction;
      try { action = actionSchema.parse(await this.planner.decide(structuredClone(state), signal)); }
      catch { reason = signal.aborted ? 'time_limit' : 'planner_failed'; break; }
      if (now() - started >= (options.maxDurationMs ?? 480_000)) { reason = 'time_limit'; break; }
      if (action.tool === 'finish') { reason = 'complete'; break; }
      const input = action.input.normalize('NFKC').trim().replace(/\s+/gu, ' ');
      const key = action.tool === 'instagram_posts' ? action.tool : `${action.tool}:${action.tool === 'read_source' ? action.input : input.toLowerCase()}`;
      let status: string;
      let found = 0;
      let rejected = 0;
      const known = state.discoveries.some(item => item.url === action.input);
      if (seen.has(key)) status = 'duplicate_query';
      else if (action.tool === 'read_source' && !known) status = 'unknown_source';
      else if (['web_search', 'google_news'].includes(action.tool) && !safeSearchQuery(input)) status = 'invalid_query';
      else {
        seen.add(key);
        state.operations++;
        state.remaining--;
        try {
          const result = await this.executor.execute({ ...action, input: action.tool === 'read_source' ? action.input : input }, signal);
          status = result.status ?? 'ok';
          found = result.discoveries.length;
          rejected = result.rejected ?? 0;
          for (const discovery of result.discoveries.slice(0, 100)) {
            try { normalizeRadarUrl(discovery.url); } catch { continue; }
            if (!state.discoveries.some(item => item.url === discovery.url)) state.discoveries.push(discovery);
          }
          for (const document of result.documents.slice(0, 100)) {
            const discovery = state.discoveries.find(item => item.url === document.discoveryUrl || item.url === document.url);
            if (!state.documents.some(item => item.url === document.url)) state.documents.push({ ...document,
              publishedAt: document.publishedAt ?? (document.method === 'google_news' ? discovery?.publishedAt ?? null : null)
            });
          }
        } catch { status = 'failed'; }
      }
      state.history.push({ tool: action.tool, input: action.input, status, found });
      this.log({ event: 'action', tool: action.tool, query: action.tool === 'read_source' ? '[source-url]' : queryForLog(input), queryId: createHash('sha256').update(key).digest('hex').slice(0, 12), status, found, rejected, operations: state.operations });
    }
    if (signal.aborted) reason = 'time_limit';
    this.log({ event: 'termination', reason, operations: state.operations, discovered: state.discoveries.length, documents: state.documents.length, tools: [...new Set(state.history.map(action => action.tool))] });
    return { ...state, reason };
  }
}
// Small function adapter for deterministic tests and non-class callers.
export function runRadarAgent(deps: RadarPlanner & RadarExecutor & { log: AgentLog }, options: AgentOptions = {}): Promise<AgentResult> {
  return new RadarAgent(deps, deps, deps.log).run(options);
}

const envelope = z.object({ candidates: z.array(z.unknown()).max(20) }).strict();
const assessedCandidate = z.object({ article: z.unknown(), relevant: z.boolean(), quote: z.string().min(10).max(1000), eventName: z.string().min(3).max(120).nullable() }).strict();
export function verifyAgentCandidates(text: string, documents: EvidenceDocument[], reject: (reason: string) => void): RadarCandidate[] {
  if (Buffer.byteLength(text) > 256_000) throw new Error('Radar output size limit exceeded.');
  let raw: z.infer<typeof envelope>;
  try { raw = envelope.parse(JSON.parse(text)); } catch { throw new Error('レーダー応答のJSONまたは全体構造が不正なため、収集を中止しました。'); }
  const normalizeText = (text: string) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  return raw.candidates.flatMap(value => {
    const checked = assessedCandidate.safeParse(value);
    if (!checked.success) { reject('invalid_assessment'); return []; }
    const assessment = checked.data;
    if (!assessment.relevant) { reject('irrelevant'); return []; }
    const articles = parseVerifiedCandidates(JSON.stringify({ candidates: [assessment.article] }), documents.map(doc => doc.url), failure => reject(failure.reason));
    if (!articles.length) return [];
    const article = articles[0];
    if (article.eventName !== undefined || article.provenance !== undefined) { reject('model_metadata'); return []; }
    const source = documents.find(doc => normalizeRadarUrl(doc.url) === normalizeRadarUrl(article.source.url));
    const quote = normalizeText(assessment.quote);
    if (!source || !normalizeText(source.text).includes(quote) || !/みずほまる/u.test(quote.replaceAll('みずほまるごとマルシェ', '')) || /瑞穂丸/u.test(quote)) { reject('unverified_evidence'); return []; }
    if (assessment.eventName && (!normalizeText(source.text).includes(normalizeText(assessment.eventName)) || /[<>\p{Cc}]/u.test(assessment.eventName))) { reject('unverified_event'); return []; }
    const supportedDate = (date: string | null | undefined, publication = false) => {
      if (!date) return true;
      const [year, month, day] = date.split('-');
      const body = normalizeText(source.text);
      const forms = [date, `${year}/${Number(month)}/${Number(day)}`, `${year}/${month}/${day}`, `${year}年${Number(month)}月${Number(day)}日`, `${year}年${month}月${day}日`];
      const published = publication && source.publishedAt && new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(source.publishedAt));
      return forms.some(form => body.includes(form)) || published === date;
    };
    if (!supportedDate(article.date, article.dateType === 'published') || !supportedDate(article.startDate) || !supportedDate(article.endDate)) { reject('unverified_date'); return []; }
    return [{ ...article, ...(assessment.eventName ? { eventName: assessment.eventName } : {}), provenance: {
      method: source.method, sourceUrl: source.url, publishedAt: source.publishedAt,
      ...(source.discoveryUrl ? { discoveryUrl: source.discoveryUrl } : {}), ...(source.postId ? { postId: source.postId } : {})
    } }];
  });
}
