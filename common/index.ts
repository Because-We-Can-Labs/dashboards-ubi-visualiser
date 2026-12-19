/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { RawXgboost, xgboostShap, xgboostUnsupported } from './tree_shap';

export const PLUGIN_ID = 'ubiVisualiser';
export const PLUGIN_NAME = 'UBI Visualiser';
export const API_BASE = '/api/ubi_visualiser';

export const JUDGE_PROVIDERS = ['anthropic', 'openai', 'typesafe'] as const;
export type JudgeProvider = (typeof JUDGE_PROVIDERS)[number];
// every provider takes an API key
export const KEYED_PROVIDERS = JUDGE_PROVIDERS;
export type KeyedProvider = JudgeProvider;
// used for any provider without a stored key
export const JUDGE_API_KEY_ENV = 'UBI_JUDGE_API_KEY';
/** Where a provider's key comes from; keys themselves never go back to the browser. */
export type KeySource = 'stored' | 'env' | null;
export type KeyStatus = Record<KeyedProvider, KeySource>;

export interface JudgeSettings {
  enabled: boolean;
  provider: JudgeProvider;
  model: string;
  base_url: string; // openai only: the OpenAI API or a compatible one (Ollama, vLLM…)
  scale: JudgeScale;
  prompt: string; // {query}, {results} and {scale} are filled in per search
  // typesafe (Jev) only: a grade whose probability is below this leaves the result unjudged
  min_confidence: number;
}

export interface Grade {
  value: number;
  label: string;
  meaning: string;
}

/** Grading scales the judge can use, best grade first. */
export const JUDGE_SCALES = {
  binary: {
    name: 'Binary (0–1)',
    grades: [
      { value: 1, label: 'Relevant', meaning: 'the result answers the query' },
      { value: 0, label: 'Not relevant', meaning: 'the result does not answer the query' },
    ],
  },
  // Wayfair ANnotation DataSet (WANDS)
  wands: {
    name: 'WANDS (0–2)',
    grades: [
      { value: 2, label: 'Exact', meaning: 'fully matches what the query asks for' },
      {
        value: 1,
        label: 'Partial',
        meaning: 'matches part of the query but misses something it asks for',
      },
      { value: 0, label: 'Irrelevant', meaning: 'does not match the query' },
    ],
  },
  // Amazon Shopping Queries dataset (ESCI)
  esci: {
    name: 'ESCI (0–3)',
    grades: [
      { value: 3, label: 'Exact', meaning: 'the product is what the shopper asked for' },
      { value: 2, label: 'Substitute', meaning: 'not exactly it, but could replace it' },
      {
        value: 1,
        label: 'Complement',
        meaning: 'goes with what they asked for, like an accessory',
      },
      { value: 0, label: 'Irrelevant', meaning: 'unrelated to the request' },
    ],
  },
} as const satisfies Record<string, { name: string; grades: readonly Grade[] }>;
export type JudgeScale = keyof typeof JUDGE_SCALES;
export const JUDGE_SCALE_IDS = Object.keys(JUDGE_SCALES) as JudgeScale[];

/** The scale as prompt text, one grade per line: "3 (Exact): the product is …". */
export const scaleText = (scale: JudgeScale) =>
  JUDGE_SCALES[scale].grades.map((g) => `${g.value} (${g.label}): ${g.meaning}`).join('\n');

export const DEFAULT_JUDGE_PROMPT = `A shopper searched for: {query}

These are the results the shop returned, in order:
{results}

Grade every result with one of these grades, given as its number:
{scale}

Answer with one grade per result, in the order given, and a short justification for each.`;

export const DEFAULT_JUDGE_SETTINGS: JudgeSettings = {
  enabled: false,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  base_url: 'https://api.openai.com/v1',
  scale: 'esci',
  prompt: DEFAULT_JUDGE_PROMPT,
  min_confidence: 0, // 0 keeps every grade; TypeSafe's docs route answers below 0.67 to a human
};

/** Problems that make the settings unusable, empty when they are fine. */
export function validateJudgeSettings(s: JudgeSettings): string[] {
  if (!s.enabled) return []; // a disabled judge is never used, and its fields are hidden
  const errors: string[] = [];
  if (!JUDGE_PROVIDERS.includes(s.provider)) errors.push(`unknown provider ${s.provider}`);
  if (!s.model.trim()) errors.push('model is required');
  if (s.provider === 'openai' && !/^https?:\/\/\S+$/.test(s.base_url))
    errors.push('base URL must be an http(s) URL');
  if (s.provider === 'typesafe' && !(s.min_confidence >= 0 && s.min_confidence <= 1))
    errors.push('confidence threshold must be between 0 and 1');
  if (!JUDGE_SCALE_IDS.includes(s.scale)) errors.push(`unknown scale ${s.scale}`);
  for (const p of ['{query}', '{results}', '{scale}'])
    if (!s.prompt.includes(p)) errors.push(`prompt must contain ${p}`);
  return errors;
}

export const docsFields = (s: Indices) =>
  s.docs_fields
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);

/** A field's value in `_source`, for a literal key or a dotted path into nested objects. */
export function sourceValue(source: unknown, field: string): unknown {
  if (source == null || typeof source !== 'object') return undefined;
  const obj = source as Record<string, unknown>;
  // own properties only: an inherited toString or constructor is not a document field
  if (Object.hasOwn(obj, field)) return obj[field];
  const dot = field.indexOf('.');
  // try every split point: a key may itself contain dots ({"a.b": {"c": 1}})
  for (let i = dot; i !== -1; i = field.indexOf('.', i + 1)) {
    const head = field.slice(0, i);
    if (!Object.hasOwn(obj, head)) continue;
    const v = sourceValue(obj[head], field.slice(i + 1));
    if (v !== undefined) return v;
  }
  return undefined;
}

// ---- running the judge ----

/** What one judgement says about a result; relevance null = judged, but not confidently. */
export interface JudgmentInfo {
  relevance: number | null; // 0-3, the scale nDCG uses
  source: 'manual' | 'llm';
  grade?: number | null; // llm: on its own scale
  scale?: JudgeScale;
  model?: string;
  reason?: string;
  confidence?: number;
}

export const maxGrade = (scale: JudgeScale) => JUDGE_SCALES[scale].grades[0].value;

/**
 * A grade as 0-3, the scale nDCG reads, so it can use manual and LLM grades alike: binary 1 -> 3,
 * WANDS 1 -> 2 (1.5 rounded), ESCI unchanged.
 */
export const toRelevance = (grade: number, scale: JudgeScale) =>
  Math.round((grade * 3) / maxGrade(scale));

/** The results as the judge reads them: one numbered line each. */
export const resultsText = (texts: string[]) => texts.map((t, i) => `[${i + 1}] ${t}`).join('\n');

// appended to every LLM prompt; the structured-output schema below enforces it where supported
const ANSWER_FORMAT =
  '\n\nReturn JSON: {"grades": [{"result": <result number>, "grade": <grade number>, "reason": "<one sentence>"}]}, ' +
  'one entry for every result.';

/** The prompt with {query}, {results} and {scale} filled in. */
export const fillPrompt = (s: JudgeSettings, query: string, texts: string[]) =>
  s.prompt
    .split('{query}')
    .join(query)
    .split('{results}')
    .join(resultsText(texts))
    .split('{scale}')
    .join(scaleText(s.scale));

/** What an LLM judge is sent: the filled prompt plus the answer format. */
export const judgePrompt = (s: JudgeSettings, query: string, texts: string[]) =>
  fillPrompt(s, query, texts) + ANSWER_FORMAT;

export const JUDGE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    grades: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          result: { type: 'integer' },
          grade: { type: 'integer' },
          reason: { type: 'string' },
        },
        required: ['result', 'grade', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['grades'],
  additionalProperties: false,
};

export interface Graded {
  grade: number | null; // null: below the confidence threshold
  reason?: string;
  confidence?: number;
}

/**
 * Checks an LLM answer: exactly one grade from the scale for each of the n results.
 * Throws on anything else, so a bad answer judges nothing rather than something wrong.
 */
export function readGrades(answer: unknown, n: number, scale: JudgeScale): Graded[] {
  const allowed = new Set<number>(JUDGE_SCALES[scale].grades.map((g) => g.value));
  const grades = (answer as { grades?: unknown } | null)?.grades;
  if (!Array.isArray(grades)) throw new Error('answer has no grades list');
  const out: Array<Graded | undefined> = new Array(n).fill(undefined);
  for (const g of grades as Array<{ result?: unknown; grade?: unknown; reason?: unknown }>) {
    const r = g?.result;
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 1 || r > n)
      throw new Error(`grade for unknown result ${String(r)}`);
    if (out[r - 1]) throw new Error(`result ${r} graded twice`);
    if (typeof g.grade !== 'number' || !allowed.has(g.grade))
      throw new Error(`result ${r}: grade ${String(g.grade)} is not on the ${scale} scale`);
    out[r - 1] = { grade: g.grade, reason: typeof g.reason === 'string' ? g.reason : undefined };
  }
  const missing = out.findIndex((g) => !g);
  if (missing >= 0) throw new Error(`no grade for result ${missing + 1}`);
  return out as Graded[];
}

/**
 * Reads TypeSafe Jev choice answers r1..rn (options are the grade values as strings).
 * The probability of the chosen grade is its confidence; below minConfidence -> null grade.
 */
export function readJevAnswers(
  answers: unknown,
  n: number,
  scale: JudgeScale,
  minConfidence: number
): Graded[] {
  const allowed = new Set<number>(JUDGE_SCALES[scale].grades.map((g) => g.value));
  const out: Graded[] = [];
  for (let i = 1; i <= n; i++) {
    const a = (answers as Record<string, unknown> | null)?.[`r${i}`] as
      { choice?: unknown; probabilities?: Record<string, unknown> } | undefined;
    const grade = Number(a?.choice);
    const p = a?.probabilities?.[String(a?.choice)];
    if (!allowed.has(grade) || typeof p !== 'number')
      throw new Error(`no usable answer for result ${i}`);
    out.push({ grade: p >= minConfidence ? grade : null, confidence: p });
  }
  return out;
}

/** Which search results the judge looks at: the list page's filters. */
export interface SearchFilters {
  q: string;
  client: string;
  from: string;
  to: string;
  segment: Segment | ''; // '' = all
  event: string; // action_name the search's own events must include; '' = any
  id?: string; // comma-separated query_ids; '' or absent = any
}

export interface UnjudgedCount {
  pairs: number; // distinct (query, result) pairs with no judgement and a document to judge
  queries: number;
  searches: number; // searches scanned
  no_document: number; // unjudged pairs whose result is not in the documents index: skipped
}

/** One graded (query, result) pair, shown in the judge popup as it comes in. */
export interface JudgedItem {
  query: string;
  document: string; // the text the judge was shown
  grade: number | null; // null: below the confidence threshold
  label: string; // the grade's name on the scale
  reason: string;
}

export interface JudgeRunResult {
  judged: number;
  uncertain: number; // jev below the threshold: stored, stays unjudged
  failed: number;
  remaining: number;
  errors: string[];
  items: JudgedItem[]; // the stored ones, in order
}

export const gradeLabel = (scale: JudgeScale, grade: number | null) =>
  grade == null
    ? 'Uncertain'
    : (JUDGE_SCALES[scale].grades.find((g) => g.value === grade)?.label ?? String(grade));

export const PAGE_SIZES = [25, 50, 100] as const;

export interface GeneralSettings {
  default_range: string; // start of the default time range, date math like now-30d
  page_size: number; // rows per page the list opens with
  ndcg_cutoff: number; // nDCG counts only the top this many results
  conversion_event: string; // the action_name that counts as a conversion, e.g. purchase
}

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  default_range: 'now-30d',
  page_size: 50,
  ndcg_cutoff: 10,
  conversion_event: 'purchase',
};

export function validateGeneralSettings(s: GeneralSettings): string[] {
  const errors: string[] = [];
  if (!/^now(-\d+[smhdwMy])?$/.test(s.default_range))
    errors.push('default time range must look like now-30d');
  if (!(PAGE_SIZES as readonly number[]).includes(s.page_size))
    errors.push(`rows per page must be one of ${PAGE_SIZES.join(', ')}`);
  if (!Number.isInteger(s.ndcg_cutoff) || s.ndcg_cutoff < 1 || s.ndcg_cutoff > 100)
    errors.push('nDCG cutoff must be a whole number from 1 to 100');
  if (!/^\S{1,100}$/.test(s.conversion_event))
    errors.push('conversion event must be one action name, without spaces');
  return errors;
}

/** Where UBI's data is; the defaults are the names the UBI plugin creates. */
export interface Indices {
  // UBI's indices are named after one prefix: <prefix>_queries, <prefix>_events and the
  // judgements index <prefix>_judgments; the three fields below always follow it
  prefix: string;
  queries: string;
  events: string;
  judgments: string; // written by you and by the LLM judge
  attribution: string; // read only: filled by an offline model (ADR 0011)
  // the product catalogue the LLM judge reads each result's text from: the index, the field
  // holding UBI's object id (_id for the document id) and the fields it is shown
  docs_index: string;
  docs_id_field: string;
  docs_fields: string; // comma-separated
}

/** The UBI index names for a prefix; 'ubi' gives UBI's own defaults. */
export const ubiIndexNames = (prefix: string) => ({
  queries: `${prefix}_queries`,
  events: `${prefix}_events`,
  judgments: `${prefix}_judgments`,
  attribution: `${prefix}_attribution`,
});

export const DEFAULT_INDICES: Indices = {
  prefix: 'ubi',
  ...ubiIndexNames('ubi'),
  docs_index: '',
  docs_id_field: '_id',
  docs_fields: 'title,description',
};

/** judgeOn: the LLM judge needs the documents index, unused otherwise. */
export function validateIndices(s: Indices, judgeOn = false): string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(s.prefix))
    errors.push('UBI data prefix: lowercase letters, digits, ".", "_" or "-"');
  // read-only indices may be patterns or lists (ubi_queries-*); judgements is written to
  const readable = /^[a-z0-9][a-z0-9._*,-]*$/;
  if (!readable.test(s.queries)) errors.push('queries index: lowercase name or pattern');
  if (!readable.test(s.events)) errors.push('events index: lowercase name or pattern');
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(s.judgments))
    errors.push('judgements index: one lowercase index name, no pattern');
  if (s.docs_index && !readable.test(s.docs_index))
    errors.push('documents index: lowercase name or pattern');
  if (judgeOn && !s.docs_index)
    errors.push('documents index is required while the LLM judge is on');
  if (!s.docs_id_field.trim()) errors.push('id field is required');
  if (judgeOn && !docsFields(s).length) errors.push('at least one text field is required');
  return errors;
}

/**
 * Query segments: rank queries by how often they were searched;
 * head is the top `head` % of all searches, torso the next `torso` %, tail the rest.
 */
export interface SegmentSettings {
  head: number; // percent of all searches
  torso: number; // percent of all searches, after the head
}

export const DEFAULT_SEGMENT_SETTINGS: SegmentSettings = { head: 33, torso: 34 };

export const SEGMENTS = ['head', 'torso', 'tail'] as const;
export type Segment = (typeof SEGMENTS)[number];

export function validateSegmentSettings(s: SegmentSettings): string[] {
  return Number.isFinite(s.head) &&
    Number.isFinite(s.torso) &&
    s.head > 0 &&
    s.torso > 0 &&
    s.head + s.torso < 100
    ? []
    : ['head and torso shares must be above 0% and leave some for the tail (sum below 100%)'];
}

/** How many queries were searched exactly `freq` times. */
export interface FrequencyCount {
  freq: number;
  queries: number;
}

export interface SegmentSummary {
  segment: Segment;
  freq_min: number | null;
  freq_max: number | null;
  queries: number;
  query_share: number;
  traffic_share: number;
}

/**
 * Frequency thresholds: a query is head when searched >= t_head times, torso when >= t_torso.
 * Queries with the same frequency always share a segment, so a segment can be empty.
 */
export function segmentThresholds(counts: FrequencyCount[], s: SegmentSettings) {
  const byFreq = [...counts].sort((a, b) => b.freq - a.freq);
  const total = byFreq.reduce((n, c) => n + c.freq * c.queries, 0);
  let sum = 0;
  const cumulative = byFreq.map((c) => ({
    freq: c.freq,
    share: (sum += c.freq * c.queries) / total,
  }));
  // the highest frequency at which the share from the top reaches the cut
  const at = (cut: number) => cumulative.find((c) => c.share >= cut / 100)?.freq ?? 0;
  return { t_head: at(s.head), t_torso: at(s.head + s.torso) };
}

export const segmentOf = (freq: number, t: { t_head: number; t_torso: number }): Segment =>
  freq >= t.t_head ? 'head' : freq >= t.t_torso ? 'torso' : 'tail';

export function segmentSummaries(counts: FrequencyCount[], s: SegmentSettings): SegmentSummary[] {
  const t = segmentThresholds(counts, s);
  const queries = counts.reduce((n, c) => n + c.queries, 0);
  const traffic = counts.reduce((n, c) => n + c.freq * c.queries, 0);
  return SEGMENTS.map((segment) => {
    const mine = counts.filter((c) => segmentOf(c.freq, t) === segment);
    const q = mine.reduce((n, c) => n + c.queries, 0);
    const f = mine.map((c) => c.freq);
    return {
      segment,
      freq_min: f.length ? Math.min(...f) : null,
      freq_max: f.length ? Math.max(...f) : null,
      queries: q,
      query_share: queries ? q / queries : 0,
      traffic_share: traffic ? mine.reduce((n, c) => n + c.freq * c.queries, 0) / traffic : 0,
    };
  });
}

export interface FrequencyResponse {
  counts: FrequencyCount[];
  approximate: boolean; // more distinct queries than were counted
}

// models in the opensearch-ltr feature store; installed is false when the plugin is absent
export interface LtrModel {
  name: string;
  feature_set: string;
  features: string[];
  type: string; // e.g. model/xgboost+json+raw
}

export interface LtrResponse {
  installed: boolean;
  models: LtrModel[];
}

/** Which optional tabs are shown; Searches and Sessions always are. */
export interface FeatureSettings {
  diversity: boolean;
  journeys: boolean;
  attribution: boolean;
}

export const DEFAULT_FEATURE_SETTINGS: FeatureSettings = {
  diversity: false,
  journeys: true,
  attribution: false, // a preview on fictional data until an attribution index exists (ADR 0011)
};

export interface Settings {
  features: FeatureSettings;
  general: GeneralSettings;
  indices: Indices;
  segments: SegmentSettings;
  judge: JudgeSettings;
}

/** Events (and search records) per action over a time range, for the event charts. */
export interface EventTimeline {
  interval: string; // the bucket width, e.g. 1d
  totals: Array<{ action: string; count: number }>; // most frequent first
  points: Array<{ t: number; action: string; count: number }>; // t: bucket start, epoch ms
}

// search records carry no action_name: they are counted under this name
export const SEARCH_RECORD = 'search (record)';

export interface SettingsResponse extends Settings {
  api_keys: KeyStatus;
}

export interface ClickStats {
  clicks: number;
  top_click_rank: number | null; // best (lowest) clicked position
  lowest_click_rank: number | null;
  rr: number; // 1 / top_click_rank, 0 when nothing was clicked
}

/**
 * Click metrics for one search from the positions of its click events.
 * shortcut: assumes 1-based position.ordinal (rank 1 = top); if your UBI client
 * sends 0-based ordinals, add 1 here.
 */
export function clickStats(positions: number[]): ClickStats {
  const valid = positions.filter((p) => Number.isFinite(p) && p > 0);
  if (!valid.length) return { clicks: 0, top_click_rank: null, lowest_click_rank: null, rr: 0 };
  const top = Math.min(...valid);
  return {
    clicks: valid.length,
    top_click_rank: top,
    lowest_click_rank: Math.max(...valid),
    rr: 1 / top,
  };
}

/** A click's 1-based rank: its own position, else where its object is in the search's results. */
export function clickRank(
  ordinal: number | undefined,
  objectId: string | undefined,
  hitIds: Array<string | null> | undefined
): number | undefined {
  if (ordinal != null) return ordinal;
  const i = objectId == null ? -1 : (hitIds ?? []).indexOf(objectId);
  return i >= 0 ? i + 1 : undefined;
}

/** Mean of reciprocal ranks; searches without clicks count as 0. */
export function meanReciprocalRank(stats: ClickStats[]): number | null {
  return stats.length ? stats.reduce((s, x) => s + x.rr, 0) / stats.length : null;
}

/**
 * Normalised discounted cumulative gain of a ranked list of relevance labels
 * (Järvelin & Kekäläinen), using exponential gain 2^label - 1 and a log2(rank + 1)
 * discount with ranks from 1. The ideal is the same labels sorted best first;
 * a missing label counts as 0. Returns null when there is nothing to normalise:
 * an empty list, or no label above 0.
 */
export function ndcg(relevances: Array<number | null>, k?: number): number | null {
  if (!relevances.length) return null;
  const gain = (label: number | null) => 2 ** (label ?? 0) - 1;
  const discounted = (gains: number[]) =>
    gains.slice(0, k).reduce((total, g, index) => total + g / Math.log2(index + 1 + 1), 0); // rank = index + 1
  const shown = relevances.map(gain);
  const best = discounted([...shown].sort((x, y) => y - x));
  return best > 0 ? discounted(shown) / best : null;
}

/** Mean of the non-null values, null when there are none. */
export function mean(values: Array<number | null>): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

/** Median of the values (mean of the middle two for an even count), null when there are none. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export interface Ndcgs {
  ndcg: number | null; // at the configured cutoff
  judged: number; // results that have a judgement
}

export interface SearchRow extends ClickStats, Ndcgs {
  query_id: string;
  user_query: string;
  segment: Segment; // over the list's time range
  client_id: string;
  application: string;
  timestamp: string;
  results: number;
  actions: Record<string, number>; // event counts by action_name
}

export interface SearchListResponse {
  total: number;
  searches: SearchRow[];
  page_mrr: number | null;
  page_ndcg: number | null;
}

export interface UbiEvent {
  action_name: string;
  timestamp: string;
  message?: string;
  event_attributes?: {
    object?: { object_id?: string; name?: string };
    position?: { ordinal?: number };
  };
}

export interface SearchDetailResponse {
  search: Omit<SearchRow, 'segment'>;
  query: string; // the DSL the application sent, as stored by UBI
  hit_ids: Array<string | null>; // null when object_id_field isn't a _source field
  judgments: Array<JudgmentInfo | null>; // per hit, same order as hit_ids
  events: UbiEvent[];
}

// ---- LTR explanation of a rescored search ----

/** The sltr rescore a stored UBI query used: model, its params and the rescore entry itself. */
export interface LtrRescore {
  model: string;
  params: Record<string, unknown>;
  rescore: Record<string, unknown>;
}

/**
 * Finds the rescore by an LTR model in the request UBI stored (rescore is an object or a list).
 * shortcut: only an sltr directly under rescore_query, not one nested in a bool; extend when needed.
 */
export function ltrRescoreOf(query: string): LtrRescore | null {
  let source: { rescore?: unknown };
  try {
    source = JSON.parse(query);
  } catch {
    return null;
  }
  for (const r of [source?.rescore ?? []].flat() as Array<Record<string, any>>) {
    const sltr = r?.query?.rescore_query?.sltr;
    if (sltr && typeof sltr.model === 'string') {
      return { model: sltr.model, params: sltr.params ?? {}, rescore: r };
    }
  }
  return null;
}

export interface LtrFeature {
  name: string;
  value: number | null; // null: the feature's query didn't match this document
  contribution: number | null; // share of the model score; null when the model can't be split
}

export interface LtrHit {
  rank: number;
  id: string;
  text: string; // the document's text fields from the documents index, '' when missing
  score: number | null; // the model's score now; null when the document is gone
  features: LtrFeature[];
}

export interface LtrExplanation {
  model: string;
  type: string;
  feature_set: string;
  params: Record<string, unknown>;
  split: boolean; // contributions computed: a linear model, or XGBoost raw JSON via TreeSHAP
  method: 'linear' | 'shap' | null; // how; null when not split
  base: number; // the score before any feature: 0 for linear, the expected output for SHAP
  unsplit_reason: string | null; // why not split, e.g. 'objective binary:logistic'
  mixed: boolean; // the search added the first-stage score to the model's: not explained here
  hits: LtrHit[];
}

export interface LtrExplanationResponse {
  ltr: LtrExplanation | null; // null when the search wasn't rescored by an LTR model
  // the model that reranked the search, when ltr is null only for want of a documents index
  needs_docs_index?: string;
}

/**
 * Splits a linear model's score: each feature adds weight × value, a feature that didn't match
 * adds 0. Throws when the parts don't add up to the score OpenSearch gave, so a wrong split
 * never shows.
 */
export function linearContributions(
  weights: Record<string, number>,
  logged: Array<{ name: string; value: number | null }>,
  score: number,
  tolerance = 1e-4
): LtrFeature[] {
  const out = logged.map(({ name, value }) => ({
    name,
    value,
    contribution: (weights[name] ?? 0) * (value ?? 0),
  }));
  const sum = out.reduce((a, f) => a + f.contribution, 0);
  if (Math.abs(sum - score) > tolerance * Math.max(1, Math.abs(score))) {
    throw new Error(`feature contributions add up to ${sum}, the model scored ${score}`);
  }
  return out;
}

/** How a model's scores split by feature, or why they can't. */
export type LtrSplitter =
  | {
      method: 'linear' | 'shap';
      base: number;
      split: (logged: Array<{ name: string; value: number | null }>, score: number) => LtrFeature[];
    }
  | { method: null; reason: string };

const closeTo = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(b));

/**
 * The splitter for a model from the LTR feature store. featureNames: the feature set's, in
 * order, for models that don't name their features. Every split is checked against the score
 * OpenSearch gave, so a model read differently from how OpenSearch reads it shows no split.
 */
export function ltrSplitter(
  type: string,
  definition: unknown,
  normalizers: Record<string, unknown> | undefined,
  featureNames: string[],
  tolerance = 1e-4
): LtrSplitter {
  if (Object.keys(normalizers ?? {}).length) return { method: null, reason: 'feature normalizers' };
  if (type === 'model/linear') {
    const weights = definition as Record<string, number>;
    return {
      method: 'linear',
      base: 0,
      split: (logged, score) => linearContributions(weights, logged, score, tolerance),
    };
  }
  if (type === 'model/xgboost+json+raw') {
    const raw = JSON.parse(definition as string) as RawXgboost;
    const why = xgboostUnsupported(raw);
    if (why) return { method: null, reason: why };
    const names = raw.learner.feature_names?.length ? raw.learner.feature_names : featureNames;
    const base = xgboostShap(
      raw,
      names.map(() => NaN)
    ).base;
    return {
      method: 'shap',
      base,
      split: (logged, score) => {
        const value = new Map(logged.map((f) => [f.name, f.value]));
        // a feature that didn't match is missing to XGBoost, as in training
        const x = names.map((n) => value.get(n) ?? NaN);
        const { contributions, output } = xgboostShap(raw, x);
        if (!closeTo(output, score, tolerance)) {
          throw new Error(`the model reads ${output} here, OpenSearch scored ${score}`);
        }
        return logged.map((f) => {
          const i = names.indexOf(f.name);
          return { ...f, contribution: i < 0 ? 0 : contributions[i] };
        });
      },
    };
  }
  return { method: null, reason: type };
}

// ---- Sessions ----

export interface SessionRow {
  session_id: string;
  start: string;
  end: string;
  duration_ms: number; // first to last activity
  searches: number; // query docs in the queries index
  actions: Record<string, number>; // event counts by action_name
}

/** Session list columns the server can sort by, over all matching sessions. */
export type SessionSort = 'start' | 'duration_ms' | 'searches';

export interface SessionListResponse {
  total: number; // sessions matching the filters, among the newest ones considered
  truncated: boolean; // the time range holds more sessions than were considered
  // over all matching sessions, not just this page; null when there are none
  min_duration_ms: number | null;
  median_duration_ms: number | null;
  max_duration_ms: number | null;
  median_searches: number | null;
  sessions: SessionRow[];
}

export interface SessionQueryDoc {
  query_id: string;
  timestamp: string;
  user_query?: string;
  query_response_hit_ids?: Array<string | null>;
}

export interface SessionEvent extends UbiEvent {
  query_id?: string;
  user_query?: string;
  event_attributes?: UbiEvent['event_attributes'] & { timestamp_origin?: string };
}

export interface JourneySearch {
  n: number; // 1-based order in the session
  query_id: string;
  timestamp: string;
  user_query: string;
  results: number | null; // null: no result list stored
  clicks: number;
  new_products: number | null; // results not returned by an earlier search of the session
  seen_before: number | null;
  overlap_previous: number | null; // Jaccard with the previous search that has a result list
}

export interface JourneyPurchase {
  object_id: string;
  timestamp: string;
  first_returned: number | null; // search n that first returned it, before the purchase
  last_returned: number | null;
  first_clicked: number | null;
  tied: number[]; // searches at the purchase's exact millisecond: order unknown
}

export interface TimelineItem {
  timestamp: string;
  action: string; // 'search' for a query doc
  object_id?: string;
  text?: string; // what the event says it was about: its user_query or message
  search?: number; // n of the search the event belongs to
  proxy_time: boolean; // timestamp borrowed from the search, not observed
}

export interface SessionJourney {
  searches: JourneySearch[];
  purchases: JourneyPurchase[];
  timeline: TimelineItem[];
  distinct_returned: number;
}

export interface SessionDetailResponse extends SessionJourney {
  session_id: string;
  truncated: boolean; // more docs than were read
  attribution: SessionAttribution | null; // null: feature off, no index or nothing for the session
}

const objectOf = (e: SessionEvent) => e.event_attributes?.object?.object_id;

/**
 * A session's searches and events, both sorted by time, as a journey: what each search added,
 * and which earlier searches returned or led to a click on each purchased product. Descriptive
 * only: a search that returned a product did not necessarily cause its purchase.
 */
export function sessionJourney(queries: SessionQueryDoc[], events: SessionEvent[]): SessionJourney {
  const t = (ts: string) => Date.parse(ts);
  const nOf = new Map(queries.map((q, i) => [q.query_id, i + 1]));
  const clicked = new Map<string, Set<string>>();
  for (const e of events) {
    const id = objectOf(e);
    if (e.action_name === 'click' && e.query_id && id) {
      clicked.set(e.query_id, (clicked.get(e.query_id) ?? new Set()).add(id));
    }
  }
  const clickCount = (qid: string) =>
    events.filter((e) => e.action_name === 'click' && e.query_id === qid).length;
  const hitsOf = (q: SessionQueryDoc) =>
    q.query_response_hit_ids?.filter((h): h is string => h != null);

  const seen = new Set<string>();
  let previous: Set<string> | null = null;
  const searches = queries.map((q, i): JourneySearch => {
    const hits = hitsOf(q);
    const s: JourneySearch = {
      n: i + 1,
      query_id: q.query_id,
      timestamp: q.timestamp,
      user_query: q.user_query ?? '',
      // every slot: an id the UBI pipeline could not read is still a returned result
      results: q.query_response_hit_ids ? q.query_response_hit_ids.length : null,
      clicks: clickCount(q.query_id),
      new_products: null,
      seen_before: null,
      overlap_previous: null,
    };
    if (hits) {
      const cur = new Set(hits);
      s.new_products = [...cur].filter((h) => !seen.has(h)).length;
      s.seen_before = cur.size - s.new_products;
      if (previous) {
        const union = new Set([...cur, ...previous]).size;
        const both = [...cur].filter((h) => previous!.has(h)).length;
        s.overlap_previous = union ? both / union : null;
      }
      cur.forEach((h) => seen.add(h));
      previous = cur;
    }
    return s;
  });

  const purchases = events
    .filter((e) => e.action_name === 'purchase' && objectOf(e))
    .map((e): JourneyPurchase => {
      const id = objectOf(e)!;
      const at = t(e.timestamp);
      const returned = queries.filter((q) => hitsOf(q)?.includes(id));
      const before = returned.filter((q) => t(q.timestamp) < at);
      const clickedBefore = queries.filter(
        (q) => t(q.timestamp) < at && clicked.get(q.query_id)?.has(id)
      );
      const n = (q?: SessionQueryDoc) => (q ? nOf.get(q.query_id)! : null);
      return {
        object_id: id,
        timestamp: e.timestamp,
        first_returned: n(before[0]),
        last_returned: n(before[before.length - 1]),
        first_clicked: n(clickedBefore[0]),
        tied: queries
          .filter(
            (q) =>
              t(q.timestamp) === at && (returned.includes(q) || clicked.get(q.query_id)?.has(id))
          )
          .map((q) => nOf.get(q.query_id)!),
      };
    });

  const timeline: TimelineItem[] = [
    ...queries.map((q, i) => ({
      timestamp: q.timestamp,
      action: 'search',
      search: i + 1,
      proxy_time: false,
    })),
    // an event mirroring a stored search would list that search twice
    ...events
      .filter((e) => !(e.action_name === 'search' && e.query_id && nOf.has(e.query_id)))
      .map((e) => ({
        timestamp: e.timestamp,
        action: e.action_name,
        object_id: objectOf(e),
        text: e.user_query || e.message || undefined,
        search: e.query_id ? nOf.get(e.query_id) : undefined,
        proxy_time: e.event_attributes?.timestamp_origin === 'query_timestamp_proxy',
      })),
  ].sort((a, b) => t(a.timestamp) - t(b.timestamp)); // stable: searches first on equal times

  return { searches, purchases, timeline, distinct_returned: seen.size };
}

/** One search with a result list in a session, against the session's earlier searches. */
export interface DiversityStep {
  size: number; // distinct products it returned
  new: number; // of those, returned by no earlier search of the session
  jaccard_prev: number | null; // overlap with the previous search's set; null for the first
}

export interface DiversityCohort {
  name: string;
  sessions: number;
  median_searches: number | null; // searches with a result list
  median_distinct: number | null; // distinct products the session's searches returned
  repeat_ratio: number | null; // mean share of returned products an earlier search had returned
  later_searches: number; // searches after the first: the base of the columns below
  novelty: number | null; // mean share of a later search's products that are new to the session
  all_new: number | null; // share of later searches with only new products
  identical: number | null; // share with the same set as the previous search
  partial: number | null; // share overlapping the previous search in part
}

export interface DiversityPosition {
  position: string; // '2' … '5', '6+'
  searches: number;
  novelty: number | null;
  identical: number | null;
  examples: string[]; // up to 5 sessions whose last search is at this position (6+: 6 or more)
}

export const DIVERSITY_METRICS = [
  'median_distinct',
  'repeat_ratio',
  'novelty',
  'all_new',
  'identical',
  'partial',
] as const;
export type DiversityMetric = (typeof DIVERSITY_METRICS)[number];

/** A metric's difference between sessions with and without the event, with a 95% range. */
export interface DiversityDifference {
  metric: DiversityMetric;
  low: number; // 2.5th percentile of (with - without) over resampled sessions
  high: number; // 97.5th percentile
  real: boolean; // the range excludes 0
}

/** Mean distinct products a group's sessions had been shown after their n-th search. */
export interface DiscoveryPoint {
  cohort: string;
  search: number; // 1 … CURVE_SEARCHES
  sessions: number; // sessions that reached this search: the mean is over them
  distinct: number;
}

export const CURVE_SEARCHES = 10;
export const CURVE_MIN_SESSIONS = 10; // fewer sessions than this: the point is left out

export interface DiversityResponse {
  cohorts: DiversityCohort[];
  positions: DiversityPosition[];
  curve: DiscoveryPoint[];
  differences: DiversityDifference[]; // empty without an event, or with fewer than 2 sessions a side
}

const BOOTSTRAP_ROUNDS = 1000;

/** Seeded PRNG (Park-Miller): the same data gives the same ranges on every reload. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a * 16807) % 2147483647;
    return (a - 1) / 2147483646;
  };
}

const share = <T>(v: T[], f: (x: T) => boolean) =>
  v.length ? v.filter(f).length / v.length : null;

/** Result diversity of sessions with 2+ searches with a result list, split by `event`. */
export function diversityReport(
  all: Array<{ id: string; steps: DiversityStep[]; has: boolean }>,
  event: string
): DiversityResponse {
  // only searches with a result list are measured: a session needs two of them, so every session
  // here has a search #2 and both tables cover the same sessions
  const sessions = all.filter((s) => s.steps.length >= 2);
  const cohort = (name: string, of: typeof sessions): DiversityCohort => {
    const withResults = of.filter((s) => s.steps.some((x) => x.size > 0));
    const later = of.flatMap((s) => s.steps.slice(1));
    return {
      name,
      sessions: of.length,
      median_searches: median(of.map((s) => s.steps.length)),
      median_distinct: median(of.map((s) => s.steps.reduce((a, x) => a + x.new, 0))),
      repeat_ratio: mean(
        withResults.map(
          (s) =>
            1 - s.steps.reduce((a, x) => a + x.new, 0) / s.steps.reduce((a, x) => a + x.size, 0)
        )
      ),
      later_searches: later.length,
      novelty: mean(later.filter((x) => x.size > 0).map((x) => x.new / x.size)),
      all_new: share(later, (x) => x.size > 0 && x.new === x.size),
      identical: share(later, (x) => x.jaccard_prev === 1),
      partial: share(
        later,
        (x) => x.jaccard_prev !== null && x.jaccard_prev > 0 && x.jaccard_prev < 1
      ),
    };
  };
  const byPosition = new Map<string, DiversityStep[]>();
  const examples = new Map<string, Set<string>>();
  for (const s of sessions)
    s.steps.slice(1).forEach((x, i) => {
      const p = i + 2 < 6 ? String(i + 2) : '6+';
      if (!byPosition.has(p)) byPosition.set(p, []);
      byPosition.get(p)!.push(x);
      if (!examples.has(p)) examples.set(p, new Set());
      // a session ending here, so each row shows different sessions
      if (examples.get(p)!.size < 5 && (p === '6+' || i + 2 === s.steps.length))
        examples.get(p)!.add(s.id);
    });
  // Resample whole sessions, not searches: searches of one session are not independent.
  // shortcut: 1000 rounds re-run cohort() over every session; slow past ~100k sessions
  const withEvent = sessions.filter((s) => s.has);
  const without = sessions.filter((s) => !s.has);
  const differences: DiversityDifference[] = [];
  if (event && withEvent.length > 1 && without.length > 1) {
    const rand = seeded(1);
    const resample = (v: typeof sessions) => v.map(() => v[Math.floor(rand() * v.length)]);
    const diffs = new Map<DiversityMetric, number[]>(DIVERSITY_METRICS.map((m) => [m, []]));
    for (let r = 0; r < BOOTSTRAP_ROUNDS; r++) {
      const a = cohort('', resample(withEvent));
      const b = cohort('', resample(without));
      for (const m of DIVERSITY_METRICS) {
        const x = a[m];
        const y = b[m];
        if (x != null && y != null) diffs.get(m)!.push(x - y);
      }
    }
    for (const m of DIVERSITY_METRICS) {
      const d = diffs.get(m)!.sort((x, y) => x - y);
      if (d.length < BOOTSTRAP_ROUNDS / 2) continue; // mostly undefined: no range
      const low = d[Math.floor(0.025 * d.length)];
      const high = d[Math.ceil(0.975 * d.length) - 1];
      differences.push({ metric: m, low, high, real: low > 0 || high < 0 });
    }
  }
  const curve: DiscoveryPoint[] = [];
  const groups: Array<[string, typeof sessions]> = event
    ? [
        [`With ${event}`, withEvent],
        [`Without ${event}`, without],
      ]
    : [['All', sessions]];
  for (const [name, of] of groups)
    for (let n = 1; n <= CURVE_SEARCHES; n++) {
      const reached = of.filter((x) => x.steps.length >= n);
      if (reached.length < CURVE_MIN_SESSIONS) break;
      const seen = reached.map((x) => x.steps.slice(0, n).reduce((a, st) => a + st.new, 0));
      curve.push({ cohort: name, search: n, sessions: reached.length, distinct: mean(seen)! });
    }
  return {
    differences,
    curve,
    cohorts: [
      ...(event
        ? [cohort(`2+ searches, ${event}`, withEvent), cohort(`2+ searches, no ${event}`, without)]
        : []),
      cohort('All with 2+ searches', sessions),
    ],
    positions: ['2', '3', '4', '5', '6+']
      .filter((p) => byPosition.has(p))
      .map((p) => {
        const v = byPosition.get(p)!;
        return {
          position: p,
          searches: v.length,
          novelty: mean(v.filter((x) => x.size > 0).map((x) => x.new / x.size)),
          identical: share(v, (x) => x.jaccard_prev === 1),
          examples: [...examples.get(p)!],
        };
      }),
  };
}

/** One purchase (or other event on a product), against the searches before it in its session. */
export interface DiscoveryRow {
  before: number; // searches in the session before the event
  first: number | null; // which of them (1 = the session's first) first returned the product
  ms: number | null; // time from that search to the event
}

export interface DiscoveryResponse {
  events: number;
  no_search_before: number; // no search earlier in the session
  not_returned: number; // searches before, none returned the product
  returned: number; // an earlier search returned it
  first_search: Array<{ bucket: string; events: number }>; // which search first returned it
  searches_after: Array<{ bucket: string; events: number }>; // searches between that and the event
  median_ms: number | null; // from the first search that returned it to the event
}

const bucketed = (values: number[], buckets: string[]) =>
  buckets.map((bucket, i) => ({
    bucket,
    events: values.filter((v) =>
      i === buckets.length - 1 ? v >= Number(bucket.replace('+', '')) : v === Number(bucket)
    ).length,
  }));

/** Where the products of an event (for example purchase) were first returned by search. */
export function discoveryReport(rows: DiscoveryRow[]): DiscoveryResponse {
  const found = rows.filter((r) => r.first != null);
  return {
    events: rows.length,
    no_search_before: rows.filter((r) => r.before === 0).length,
    not_returned: rows.filter((r) => r.before > 0 && r.first == null).length,
    returned: found.length,
    first_search: bucketed(
      found.map((r) => r.first!),
      ['1', '2', '3', '4', '5+']
    ),
    searches_after: bucketed(
      found.map((r) => r.before - r.first!),
      ['0', '1', '2', '3+']
    ),
    median_ms: median(found.map((r) => r.ms!)),
  };
}

// ---- Journeys: action paths per session ----

export const JOURNEY_RULES_VERSION = 1; // bump when the tokens or their order rules change

// the conversion event the user picks is added to either preset
export const JOURNEY_PRESETS = {
  search: ['search', 'click'],
  full: ['search', 'click', 'product_view', 'add_to_cart', 'remove_from_cart'],
} as const;
export type JourneyPreset = keyof typeof JOURNEY_PRESETS;
export type JourneyMode = 'exact' | 'compressed' | 'abstract';
export type JourneyCohort = 'all' | 'with' | 'without'; // sessions with or without the conversion

/** One session as the cluster returns it: its kept actions in time order. */
export interface RawJourney {
  id: string;
  start: number; // first doc of the session, ms
  tied: boolean; // two kept actions share a timestamp: their order is a tie-break
  proxy: boolean; // clicks timed by their search (grouped as click ×n right after it)
  seq: Array<[string, number]>; // [action, count]; count > 1 only for a click group
  ex: Record<string, number>; // actions left out, by name
}

/** A token's key: `action` or `action*count`. Keys, not display text, identify paths. */
const tokenKey = (a: string, n: number) => (n > 1 ? `${a}*${n}` : a);
export const tokenAction = (key: string) => key.split('*')[0];
export const tokenCount = (key: string) => Number(key.split('*')[1] ?? 1);

/** A session's path: truncated at its first conversion event, else ended by `end`. */
export function journeyPath(
  seq: Array<[string, number]>,
  mode: JourneyMode,
  conversion = '' // '': none, the path runs to its end
): string[] {
  const cut = conversion ? seq.findIndex(([a]) => a === conversion) : -1;
  const tokens: Array<[string, number]> = [
    ...(cut >= 0 ? seq.slice(0, cut + 1) : seq),
    ...(cut >= 0 ? [] : [['end', 1] as [string, number]]),
  ];
  if (mode === 'exact') return tokens.map(([a, n]) => tokenKey(a, n));
  const runs: Array<[string, number]> = [];
  for (const [a, n] of tokens) {
    const last = runs[runs.length - 1];
    if (last && last[0] === a) last[1] += n;
    else runs.push([a, n]);
  }
  return runs.map(([a, n]) => tokenKey(a, mode === 'abstract' ? 1 : n));
}

export interface JourneyPathRow {
  path: string[];
  sessions: number;
  share: number; // of the eligible sessions
  median_searches: number | null;
  examples: string[];
}

/** How the chosen conversion's events in the range connect to sessions and searches. */
export interface ConversionCheck {
  total: number; // events of the conversion action in the range
  no_session: number; // of them, without session_id: in no path
  no_session_linked: number; // of those, whose query_id matches a logged search
}

/** Sessions that went the same way up to their conversion or end, and how many converted. */
export interface JourneyPatternRow {
  path: string[]; // the path without its last token (the conversion or end)
  sessions: number;
  converted: number;
  rate: number;
}

export interface JourneyReport {
  version: number;
  conversion_check?: ConversionCheck; // set when a conversion is chosen
  // set when a conversion is chosen: by pattern, over every cohort (the cohort only picks paths)
  patterns?: JourneyPatternRow[];
  conversion_rate?: number; // of the sessions with the minimum searches
  eligible: number; // sessions starting in the range with the minimum searches, in the cohort
  started_before: number; // read because they had activity in the range, but started earlier
  distinct_paths: number;
  shown_sessions: number; // sessions the listed paths cover
  tied: number;
  proxy: number;
  excluded: Record<string, number>;
  paths: JourneyPathRow[];
}

/** Path frequencies of a session population. */
export function journeyReport(
  raw: RawJourney[],
  o: {
    from: number;
    mode: JourneyMode;
    cohort: JourneyCohort;
    conversion: string; // the action that ends a path; '' for none
    min_searches: number;
    top: number;
  }
): JourneyReport {
  const started = raw.filter((s) => s.start >= o.from);
  const base = started
    .map((s) => ({
      s,
      path: journeyPath(s.seq, o.mode, o.conversion),
      converted: !!o.conversion && s.seq.some(([a]) => a === o.conversion),
      searches: s.seq.filter(([a]) => a === 'search').length,
    }))
    .filter((x) => x.searches >= o.min_searches);
  const eligible = base.filter((x) => o.cohort === 'all' || (o.cohort === 'with') === x.converted);

  const byPath = new Map<string, { path: string[]; searches: number[]; ids: string[] }>();
  for (const x of eligible) {
    const k = x.path.join('>');
    if (!byPath.has(k)) byPath.set(k, { path: x.path, searches: [], ids: [] });
    const g = byPath.get(k)!;
    g.searches.push(x.searches);
    g.ids.push(x.s.id);
  }
  const paths = [...byPath.values()]
    .sort((a, b) => b.ids.length - a.ids.length || a.path.join('>').localeCompare(b.path.join('>')))
    .slice(0, o.top)
    .map((g) => ({
      path: g.path,
      sessions: g.ids.length,
      share: eligible.length ? g.ids.length / eligible.length : 0,
      median_searches: median(g.searches),
      examples: [...g.ids].sort().slice(0, 5),
    }));

  const byPattern = new Map<string, JourneyPatternRow>();
  for (const x of base) {
    const path = x.path.slice(0, -1);
    const k = path.join('>');
    const g = byPattern.get(k) ?? { path, sessions: 0, converted: 0, rate: 0 };
    g.sessions++;
    if (x.converted) g.converted++;
    g.rate = g.converted / g.sessions;
    byPattern.set(k, g);
  }
  const patterns = [...byPattern.values()]
    .sort((a, b) => b.sessions - a.sessions || a.path.join('>').localeCompare(b.path.join('>')))
    .slice(0, o.top);

  const excluded: Record<string, number> = {};
  for (const s of started)
    for (const [a, n] of Object.entries(s.ex)) excluded[a] = (excluded[a] ?? 0) + n;
  return {
    version: JOURNEY_RULES_VERSION,
    eligible: eligible.length,
    started_before: raw.length - started.length,
    distinct_paths: byPath.size,
    shown_sessions: paths.reduce((a, p) => a + p.sessions, 0),
    tied: eligible.filter((x) => x.s.tied).length,
    proxy: eligible.filter((x) => x.s.proxy).length,
    excluded,
    paths,
    ...(o.conversion
      ? {
          patterns,
          conversion_rate: base.length ? base.filter((x) => x.converted).length / base.length : 0,
        }
      : {}),
  };
}

/** One document of the attribution index (ADR 0011); written by an offline model, never here. */
export interface AttributionDoc {
  query_id: string;
  session_id: string;
  timestamp: string;
  p_before: number;
  p_after: number;
  delta: number;
  credit: number; // adds up to 1 per converted session
  last_search_credit: number; // 1 for the last search before the purchase
  converted: boolean; // a purchase follows this search in its session
  class: string;
  model_version: string;
  schema_version: number;
}

export const ATTRIBUTION_SCHEMA_VERSION = 1;
export const ATTRIBUTION_PRECISION = 40000; // cardinality is exact below this many sessions

/** The overview aggregations of one model version, as OpenSearch returns them. */
export interface AttributionAggs {
  sessions: { value: number };
  converted: { value: number };
  credit: { value: number };
  earlier: { credit: { value: number } };
  multi: { sessions: { value: number } };
  falls: { doc_count: number };
  classes: {
    buckets: Array<{
      key: string;
      doc_count: number;
      credit: { value: number };
      last: { value: number };
    }>;
  };
}

export interface AttributionClass {
  class: string;
  searches: number;
  credit_share: number; // share of all learned credit
  last_share: number; // share of all last-search credit
}

export type AttributionReport =
  | { status: 'missing' | 'empty'; index: string }
  | { status: 'unsupported'; index: string; schema_versions: number[] }
  | {
      status: 'ok';
      index: string;
      model_version: string;
      model_versions: string[];
      sessions: number;
      converted_sessions: number;
      multi_search_conversions: number;
      multi_search_share: number | null; // of converted sessions
      earlier_credit_share: number | null; // credit to searches that were not the last one
      credit_total: number; // equals converted_sessions unless sessions cross the range's edge
      falls: number; // searches after which the predicted chance fell
      classes: AttributionClass[];
      approximate: boolean;
    };

/** The overview of one model version from its aggregations. */
export function attributionReport(
  a: AttributionAggs,
  o: { index: string; model_version: string; model_versions: string[] }
): AttributionReport {
  const credit = a.credit.value;
  const converted = Math.round(a.converted.value); // one last search per converted session
  const last = a.classes.buckets.reduce((s, b) => s + b.last.value, 0);
  return {
    status: 'ok',
    ...o,
    sessions: a.sessions.value,
    converted_sessions: converted,
    multi_search_conversions: a.multi.sessions.value,
    multi_search_share: converted ? a.multi.sessions.value / converted : null,
    earlier_credit_share: credit ? a.earlier.credit.value / credit : null,
    credit_total: credit,
    falls: a.falls.doc_count,
    classes: a.classes.buckets
      .map((b) => ({
        class: b.key,
        searches: b.doc_count,
        credit_share: credit ? b.credit.value / credit : 0,
        last_share: last ? b.last.value / last : 0,
      }))
      .sort((x, y) => y.credit_share - x.credit_share || x.class.localeCompare(y.class)),
    approximate:
      a.sessions.value > ATTRIBUTION_PRECISION || a.multi.sessions.value > ATTRIBUTION_PRECISION,
  };
}

/** The classes that learned attribution credits more than last-search does, or null if none. */
export function undervaluedClasses(classes: AttributionClass[]) {
  const up = classes.filter((c) => c.credit_share > c.last_share);
  if (!up.length) return null;
  return {
    classes: up.map((c) => c.class),
    credit_share: up.reduce((s, c) => s + c.credit_share, 0),
    last_share: up.reduce((s, c) => s + c.last_share, 0),
  };
}

/** One search of a session as an attribution model scored it. */
export interface AttributionPoint {
  n: number; // the search's order in the session
  query_id: string;
  p_after: number;
  delta: number;
  credit: number;
}

export interface SessionAttribution {
  model_version: string;
  model_versions: string[];
  base: number; // the chance before the first scored search
  points: AttributionPoint[];
}

/**
 * A session's attribution documents matched to its searches by query_id, for one model version:
 * the one with the most documents in the session (ties by name). Documents of searches the
 * session panel did not read are left out.
 */
export function sessionAttribution(
  docs: AttributionDoc[],
  searches: Array<Pick<JourneySearch, 'n' | 'query_id'>>
): SessionAttribution | null {
  const count = new Map<string, number>();
  for (const d of docs) count.set(d.model_version, (count.get(d.model_version) ?? 0) + 1);
  const versions = [...count.keys()].sort(
    (a, b) => count.get(b)! - count.get(a)! || a.localeCompare(b)
  );
  if (!versions.length) return null;
  const nOf = new Map<string, number>();
  for (const s of searches) if (!nOf.has(s.query_id)) nOf.set(s.query_id, s.n); // a repeated id: its first search
  const mine = docs
    .filter((d) => d.model_version === versions[0] && nOf.has(d.query_id))
    .map((d) => ({ d, n: nOf.get(d.query_id)! }))
    .sort((a, b) => a.n - b.n);
  if (!mine.length) return null;
  return {
    model_version: versions[0],
    model_versions: versions,
    base: mine[0].d.p_before,
    points: mine.map(({ d, n }) => ({
      n,
      query_id: d.query_id,
      p_after: d.p_after,
      delta: d.delta,
      credit: d.credit,
    })),
  };
}

/** A search worth a look, with its session. */
export interface AttributionSessionRow {
  session_id: string;
  query_id: string;
  credit: number;
  delta: number;
}

/** One scored search of a session, for the examples' journey. */
export interface AttributionStep {
  query: string | null; // null when the queries index has no text for it
  delta: number;
  credit: number;
}

/** A converted session where a query helped without being the last search. */
export interface AttributionExample {
  session_id: string;
  credit: number; // the query's search's share of the session's conversion
  steps: AttributionStep[]; // the session's scored searches in order
}

export interface AttributionExamples {
  query: string;
  sessions: number; // all such sessions in range, of which rows are the most credited
  rows: AttributionExample[];
  truncated: boolean; // the query had more searches than were looked up
}

export interface AttributionSessions {
  assisted: AttributionSessionRow[]; // most credit to a search that was not the last one
  friction: AttributionSessionRow[]; // the largest falls in predicted chance
}

export interface QueryCreditRow {
  query: string;
  searches: number; // credited searches of the query
  last: number; // conversions credited to it by last-search attribution
  learned: number; // conversions credited to it by the model
  difference: number; // learned - last
}

export interface QueryContribution {
  rows: QueryCreditRow[]; // the largest differences either way, at most the limit
  queries: number; // distinct queries with credit
  searches: number; // credited searches read
  truncated: boolean; // more credited searches than were read
  unmatched: number; // credited searches whose query_id is not in the queries index
  single_text: boolean; // every credited search has the same text: no per-query view
  undervalued: number; // queries the model credits with at least one conversion more than last search
}

export const UNDERVALUED_MIN = 1; // conversions more than last-search credit

/** Credit per query text, last-search against learned; largest differences first. */
export function queryContribution(
  docs: Array<Pick<AttributionDoc, 'query_id' | 'credit' | 'last_search_credit'>>,
  text: Map<string, string>,
  o: { limit: number; truncated: boolean }
): QueryContribution {
  const by = new Map<string, QueryCreditRow>();
  let unmatched = 0;
  for (const d of docs) {
    const q = text.get(d.query_id);
    if (q === undefined) {
      unmatched++;
      continue;
    }
    const r = by.get(q) ?? { query: q, searches: 0, last: 0, learned: 0, difference: 0 };
    r.searches++;
    r.last += d.last_search_credit;
    r.learned += d.credit;
    r.difference = r.learned - r.last;
    by.set(q, r);
  }
  const all = [...by.values()];
  return {
    rows: [...all]
      .sort(
        (a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.query.localeCompare(b.query)
      )
      .slice(0, o.limit),
    queries: all.length,
    searches: docs.length,
    truncated: o.truncated,
    unmatched,
    single_text: all.length === 1 && docs.length - unmatched > 1,
    undervalued: all.filter((r) => r.difference >= UNDERVALUED_MIN).length,
  };
}
