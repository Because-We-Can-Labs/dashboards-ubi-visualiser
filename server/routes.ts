/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'crypto';
import { schema } from '@osd/config-schema';
import { IRouter, OpenSearchClient } from '../../../src/core/server';
import { judgeResults } from './judge';
import {
  API_BASE,
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_INDICES,
  ubiIndexNames,
  ConversionCheck,
  EventTimeline,
  JourneyCohort,
  SEARCH_RECORD,
  DEFAULT_JUDGE_SETTINGS,
  DEFAULT_FEATURE_SETTINGS,
  DEFAULT_SEGMENT_SETTINGS,
  FeatureSettings,
  docsFields,
  sourceValue,
  FrequencyCount,
  FrequencyResponse,
  GeneralSettings,
  Graded,
  gradeLabel,
  Indices,
  JUDGE_API_KEY_ENV,
  JudgeRunResult,
  JudgeSettings,
  JudgmentInfo,
  KEYED_PROVIDERS,
  KeyedProvider,
  KeyStatus,
  LtrExplanationResponse,
  LtrFeature,
  LtrResponse,
  ltrSplitter,
  ltrRescoreOf,
  mean,
  meanReciprocalRank,
  median,
  diversityReport,
  journeyReport,
  JourneyReport,
  JOURNEY_PRESETS,
  ATTRIBUTION_PRECISION,
  ATTRIBUTION_SCHEMA_VERSION,
  AttributionAggs,
  attributionReport,
  AttributionDoc,
  AttributionSessionRow,
  AttributionExamples,
  AttributionStep,
  AttributionSessions,
  sessionAttribution,
  queryContribution,
  QueryContribution,
  AttributionReport,
  RawJourney,
  discoveryReport,
  DiscoveryResponse,
  DiscoveryRow,
  DiversityResponse,
  DiversityStep,
  ndcg,
  SearchDetailResponse,
  SearchFilters,
  SearchListResponse,
  SearchRow,
  Segment,
  segmentOf,
  SegmentSettings,
  segmentThresholds,
  Settings,
  SettingsResponse,
  toRelevance,
  UbiEvent,
  UnjudgedCount,
  validateGeneralSettings,
  validateIndices,
  validateJudgeSettings,
  validateSegmentSettings,
  SessionDetailResponse,
  SessionEvent,
  sessionJourney,
  SessionListResponse,
  SessionQueryDoc,
  SessionRow,
  clickRank,
} from '../common';

const ORDINAL = 'event_attributes.position.ordinal';
const OBJECT_ID = 'event_attributes.object.object_id';

// the parts of OpenSearch responses these routes read
interface LtrStoreModel {
  name: string;
  model: {
    feature_set: { name: string; features: Array<{ name: string }> };
    model: {
      type: string;
      definition: unknown; // linear: { feature: weight }
      feature_normalizers?: Record<string, unknown>;
    };
  };
}
interface Hits<T> {
  hits: { total: { value: number }; hits: Array<{ _source: T }> };
}
interface Bucket<K = string> {
  key: K;
  doc_count: number;
}
interface EventAggs {
  aggregations: {
    q: {
      buckets: Array<
        Bucket & {
          clicks: {
            pos: { buckets: Array<Bucket<number>> };
            unplaced: { o: { buckets: Bucket[] } };
          };
          actions: { buckets: Bucket[] };
        }
      >;
    };
  };
}
interface Judgment extends Omit<JudgmentInfo, 'source'> {
  user_query: string;
  object_id: string;
  source?: string; // anything but 'llm' (none, or 'click' in older docs) reads as manual
}

/** The HTTP status of an OpenSearch client error, 500 for anything else. */
function statusOf(e: unknown): number {
  const code = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : 500;
}
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// OpenSearchClient (an Omit<> of the client) loses search()'s response generic, so the
// response types are declared where the responses are received
async function searchHits<T>(
  client: OpenSearchClient,
  index: string,
  body: Record<string, unknown>
) {
  const res: { body: Hits<T> } = await client.search({ index, body });
  return res.body.hits;
}

type Judgments = Map<string, Map<string, JudgmentInfo>>;

/**
 * user_query -> object_id -> judgement; empty when the index doesn't exist yet.
 * A manual judgement wins over an LLM one for the same result: a person decided it.
 */
async function loadJudgments(
  client: OpenSearchClient,
  ix: Indices,
  userQueries: string[],
  complete = false
) {
  const out: Judgments = new Map();
  const queries = [...new Set(userQueries)];
  if (!queries.length) return out;
  try {
    // shortcut: one page of 10000; fine for demo data, page with search_after for more
    const hits = await searchHits<Judgment>(client, ix.judgments, {
      size: 10000,
      query: { terms: { user_query: queries } },
    });
    // the judge must see every judgement, or it would pay to judge known results again
    if (complete && hits.hits.length === 10000)
      throw new Error('more than 10000 judgements for these searches: narrow the filters');
    for (const { _source: j } of hits.hits) {
      const forQuery = out.get(j.user_query) ?? new Map<string, JudgmentInfo>();
      const { user_query: _q, object_id: _o, source, ...rest } = j;
      const info: JudgmentInfo = { ...rest, source: source === 'llm' ? 'llm' : 'manual' };
      if (forQuery.get(j.object_id)?.source !== 'manual') forQuery.set(j.object_id, info);
      out.set(j.user_query, forQuery);
    }
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
  }
  return out;
}

const judgmentsOf = (doc: QueryDoc, judgments: Judgments) => {
  const j = judgments.get(doc.user_query ?? '');
  return (doc.query_response_hit_ids ?? []).map(
    (id) => (id != null ? j?.get(id) : undefined) ?? null
  );
};

const relevances = (doc: QueryDoc, judgments: Judgments) =>
  judgmentsOf(doc, judgments).map((j) => j?.relevance ?? null);

interface QueryDoc {
  query_id: string;
  user_query?: string;
  client_id?: string;
  application?: string;
  timestamp: string;
  query?: string;
  query_response_hit_ids?: Array<string | null>; // null when object_id_field isn't a _source field
}

/** The list page's filters as an OpenSearch bool filter on ubi_queries. */
function searchFilter({ q, client, from, to, id }: SearchFilters) {
  const filter: object[] = [{ range: { timestamp: { gte: from, lte: to } } }];
  if (id) filter.push({ terms: { query_id: id.split(',') } });
  if (q) filter.push({ prefix: { user_query: { value: q, case_insensitive: true } } });
  if (client) filter.push({ term: { client_id: client } });
  return filter;
}

interface EventSummary {
  positions: number[];
  unplaced?: string[]; // objects of clicks without a position, one entry per click
  actions: Record<string, number>;
}

/** Click positions and action counts per query_id, in one aggregation. */
async function summarizeEvents(client: OpenSearchClient, ix: Indices, queryIds: string[]) {
  const out = new Map<string, EventSummary>();
  if (!queryIds.length) return out;
  const { body }: { body: EventAggs } = await client.search({
    index: ix.events,
    body: {
      size: 0,
      query: { terms: { query_id: queryIds } },
      aggs: {
        q: {
          terms: { field: 'query_id', size: queryIds.length },
          aggs: {
            // clicks only: carts and purchases happen at the same positions
            clicks: {
              filter: { term: { action_name: 'click' } },
              aggs: {
                pos: { terms: { field: ORDINAL, size: 1000 } },
                unplaced: {
                  filter: { bool: { must_not: { exists: { field: ORDINAL } } } },
                  aggs: { o: { terms: { field: OBJECT_ID, size: 1000 } } },
                },
              },
            },
            actions: { terms: { field: 'action_name', size: 50 } },
          },
        },
      },
    },
  });
  for (const b of body.aggregations.q.buckets) {
    const positions: number[] = [];
    for (const p of b.clicks.pos.buckets)
      for (let i = 0; i < p.doc_count; i++) positions.push(Number(p.key));
    const unplaced: string[] = [];
    for (const o of b.clicks.unplaced.o.buckets)
      for (let i = 0; i < o.doc_count; i++) unplaced.push(o.key);
    const actions: Record<string, number> = {};
    for (const a of b.actions.buckets) actions[a.key] = a.doc_count;
    out.set(b.key, { positions, unplaced, actions });
  }
  return out;
}

function toRow(
  doc: QueryDoc,
  ev: EventSummary | undefined,
  rel: Array<number | null>,
  cutoff: number
): Omit<SearchRow, 'segment'> {
  return {
    ndcg: ndcg(rel, cutoff),
    judged: rel.filter((r) => r != null).length,
    query_id: doc.query_id,
    user_query: doc.user_query ?? '',
    client_id: doc.client_id ?? '',
    application: doc.application ?? '',
    timestamp: doc.timestamp,
    results: doc.query_response_hit_ids?.length ?? 0,
    actions: ev?.actions ?? {},
    ...clickStats([
      ...(ev?.positions ?? []),
      ...(ev?.unplaced ?? []).map((o) => clickRank(undefined, o, doc.query_response_hit_ids) ?? 0),
    ]),
    // all click events, also those without a usable position (those only skip the click ranks and RR)
    clicks: ev?.actions.click ?? 0,
  };
}

const SETTINGS_INDEX = 'ubi_visualiser_settings';
// where versions before the rename to UBI Visualiser kept them: read while the new index lacks a section
const LEGACY_SETTINGS_INDEX = 'ubi_search_log_settings';

/** One doc per section; a section never saved reads as its defaults. */
const segmentSchema = schema.oneOf(
  [schema.literal(''), schema.literal('head'), schema.literal('torso'), schema.literal('tail')],
  { defaultValue: '' }
);

const eventSchema = schema.string({ defaultValue: '', maxLength: 200 });

interface FrequencyAggs {
  aggregations?: {
    q: { buckets: Array<{ key: string; doc_count: number }>; sum_other_doc_count: number };
  };
}

async function readSection<T extends object>(
  client: OpenSearchClient,
  id: string,
  defaults: T,
  index = SETTINGS_INDEX
): Promise<T> {
  try {
    const { body }: { body: { _source: Partial<T> } } = await client.get({ index, id });
    // only the fields defaults knows: a field removed from the plugin may still be stored,
    // and sending it back with the next save would fail validation
    const out = { ...defaults };
    for (const k of Object.keys(defaults) as Array<keyof T>)
      if (body._source[k] !== undefined) out[k] = body._source[k] as T[keyof T];
    return out;
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
    // nothing saved here yet: an install from before the rename may have it in the old index
    return index === SETTINGS_INDEX
      ? readSection(client, id, defaults, LEGACY_SETTINGS_INDEX)
      : defaults;
  }
}

const readGeneral = (client: OpenSearchClient) =>
  readSection<GeneralSettings>(client, 'general', DEFAULT_GENERAL_SETTINGS);

const readSegments = (client: OpenSearchClient) =>
  readSection<SegmentSettings>(client, 'segments', DEFAULT_SEGMENT_SETTINGS);

// the UBI index names always follow the prefix, whatever an older version stored
const readIndices = async (client: OpenSearchClient): Promise<Indices> => {
  const s = await readSection<Indices>(client, 'indices', DEFAULT_INDICES);
  return { ...s, ...ubiIndexNames(s.prefix) };
};

async function readSettings(client: OpenSearchClient): Promise<Settings> {
  return {
    features: await readSection<FeatureSettings>(client, 'features', DEFAULT_FEATURE_SETTINGS),
    general: await readGeneral(client),
    indices: await readIndices(client),
    segments: await readSegments(client),
    judge: await readSection<JudgeSettings>(client, 'judge', DEFAULT_JUDGE_SETTINGS),
  };
}

// stored keys sit in their own settings doc; nothing here ever returns them, only KeyStatus
const KEYS_ID = 'api_keys';
type StoredKeys = Partial<Record<KeyedProvider, string>>;
const NO_KEYS: StoredKeys = { anthropic: undefined, openai: undefined, typesafe: undefined };
const readStoredKeys = (client: OpenSearchClient) =>
  readSection<StoredKeys>(client, KEYS_ID, NO_KEYS);

async function keyStatus(client: OpenSearchClient): Promise<KeyStatus> {
  const stored = await readStoredKeys(client);
  const env = Boolean(process.env[JUDGE_API_KEY_ENV]);
  const status = {} as KeyStatus;
  for (const p of KEYED_PROVIDERS) status[p] = stored[p] ? 'stored' : env ? 'env' : null;
  return status;
}

const settingsResponse = async (
  client: OpenSearchClient,
  settings: Settings
): Promise<SettingsResponse> => ({
  ...settings,
  api_keys: await keyStatus(client),
});

export function defineRoutes(router: IRouter) {
  router.get(
    { path: `${API_BASE}/settings`, validate: false },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        return response.ok({ body: await settingsResponse(os, await readSettings(os)) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.put(
    {
      path: `${API_BASE}/settings`,
      validate: {
        body: schema.object({
          features: schema.object({
            diversity: schema.boolean(),
            journeys: schema.boolean(),
            attribution: schema.boolean(),
          }),
          general: schema.object({
            default_range: schema.string({ maxLength: 20 }),
            // literals spelled out: schema.oneOf needs a tuple; validateGeneralSettings checks PAGE_SIZES too
            page_size: schema.oneOf([schema.literal(25), schema.literal(50), schema.literal(100)]),
            ndcg_cutoff: schema.number({ min: 1, max: 100 }),
            conversion_event: schema.string({ maxLength: 100 }),
          }),
          segments: schema.object({
            head: schema.number(),
            torso: schema.number(),
          }),
          indices: schema.object({
            prefix: schema.string({ maxLength: 200 }),
            queries: schema.string({ maxLength: 255 }),
            events: schema.string({ maxLength: 255 }),
            judgments: schema.string({ maxLength: 255 }),
            attribution: schema.string({ maxLength: 255 }),
            docs_index: schema.string({ maxLength: 255 }),
            docs_id_field: schema.string({ maxLength: 255 }),
            docs_fields: schema.string({ maxLength: 1000 }),
          }),
          judge: schema.object({
            enabled: schema.boolean(),
            provider: schema.oneOf([
              schema.literal('anthropic'),
              schema.literal('openai'),
              schema.literal('typesafe'),
            ]),
            model: schema.string({ maxLength: 200 }),
            base_url: schema.string({ maxLength: 500 }),
            scale: schema.oneOf([
              schema.literal('binary'),
              schema.literal('wands'),
              schema.literal('esci'),
            ]),
            prompt: schema.string({ maxLength: 20000 }),
            min_confidence: schema.number({ min: 0, max: 1 }),
          }),
        }),
      },
    },
    async (context, request, response) => {
      const settings: Settings = request.body;
      Object.assign(settings.indices, ubiIndexNames(settings.indices.prefix));
      const errors = [
        ...validateGeneralSettings(settings.general),
        ...validateIndices(settings.indices, settings.judge.enabled),
        ...validateSegmentSettings(settings.segments),
        ...validateJudgeSettings(settings.judge),
      ];
      if (errors.length) return response.badRequest({ body: { message: errors.join('; ') } });
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        for (const [id, body] of Object.entries(settings)) {
          // the settings index maps fields dynamically across sections: a stored indices.attribution
          // (a name) would clash with features.attribution (a boolean). It follows the prefix anyway.
          const doc = id === 'indices' ? { ...body, attribution: undefined } : body;
          await os.index({ index: SETTINGS_INDEX, id, body: doc, refresh: 'wait_for' });
        }
        return response.ok({ body: await settingsResponse(os, settings) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  const keyParams = schema.object({
    provider: schema.oneOf([
      schema.literal('anthropic'),
      schema.literal('openai'),
      schema.literal('typesafe'),
    ]),
  });

  // write-only: set (value) or remove (no value) one provider's key, answer with KeyStatus only
  async function setKey(os: OpenSearchClient, provider: KeyedProvider, value?: string) {
    const stored = await readStoredKeys(os);
    if (value) stored[provider] = value;
    else delete stored[provider];
    await os.index({ index: SETTINGS_INDEX, id: KEYS_ID, body: stored, refresh: 'wait_for' });
    return keyStatus(os);
  }

  router.put(
    {
      path: `${API_BASE}/api_keys/{provider}`,
      validate: {
        params: keyParams,
        body: schema.object({ api_key: schema.string({ minLength: 1, maxLength: 2000 }) }),
      },
    },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        const status = await setKey(os, request.params.provider, request.body.api_key.trim());
        return response.ok({ body: status });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.delete(
    { path: `${API_BASE}/api_keys/{provider}`, validate: { params: keyParams } },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        const status = await setKey(os, request.params.provider);
        return response.ok({ body: status });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // the LTR tab: shown only when opensearch-ltr is installed
  router.get({ path: `${API_BASE}/ltr`, validate: false }, async (context, request, response) => {
    const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
    try {
      const { body: plugins }: { body: Array<{ component: string }> } = await os.cat.plugins({
        format: 'json',
        h: 'component',
      });
      const out: LtrResponse = { installed: false, models: [] };
      if (plugins.some((p) => p.component === 'opensearch-ltr')) {
        out.installed = true;
        // shortcut: first 1000 models of the default store, enough for any real feature store
        const { body } = await os.transport.request({
          method: 'GET',
          path: '/_ltr/_model',
          querystring: { size: 1000 },
        });
        out.models = (body as Hits<LtrStoreModel>).hits.hits.map(({ _source: m }) => ({
          name: m.name,
          feature_set: m.model.feature_set.name,
          features: m.model.feature_set.features.map((f) => f.name),
          type: m.model.model.type,
        }));
      }
      return response.ok({ body: out });
    } catch (e) {
      return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
    }
  });

  // the details view's LTR section: the stored rescore replayed on the result documents
  router.get(
    {
      path: `${API_BASE}/searches/{id}/ltr`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const found = await searchHits<QueryDoc>(os, ix.queries, {
          size: 1,
          query: { term: { query_id: request.params.id } },
        });
        const doc = found.hits[0]?._source;
        if (!doc) return response.notFound({ body: { message: `no search ${request.params.id}` } });
        const out = await explainLtr(os, ix, doc);
        return response.ok({ body: out });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // the action names of events tied to a search: the options of the list's event filter
  router.get(
    {
      path: `${API_BASE}/events/actions`,
      validate: { query: schema.object({ linked: schema.boolean({ defaultValue: true }) }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { body }: { body: { aggregations: { a: { buckets: Array<{ key: string }> } } } } =
          await os.search({
            index: (await readIndices(os)).events,
            body: {
              size: 0,
              // for the search list only actions tied to a search: others can never match
              query: request.query.linked ? { exists: { field: 'query_id' } } : { match_all: {} },
              aggs: { a: { terms: { field: 'action_name', size: 200 } } },
            },
          });
        return response.ok({ body: body.aggregations.a.buckets.map((b) => b.key).sort() });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // how many events of each action, and search records, in a range and over time
  router.get(
    {
      path: `${API_BASE}/events/timeline`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const byAction = { terms: { field: 'action_name', size: 200, missing: SEARCH_RECORD } };
        const { body } = await os.search({
          index: `${ix.queries},${ix.events}`,
          body: {
            size: 0,
            query: { range: { timestamp: { gte: request.query.from, lte: request.query.to } } },
            aggs: {
              total: byAction,
              time: {
                auto_date_histogram: { field: 'timestamp', buckets: 60 },
                aggs: { a: byAction },
              },
            },
          },
        });
        type Buckets = Array<{ key: string; doc_count: number }>;
        const out: EventTimeline = {
          interval: body.aggregations.time.interval,
          totals: (body.aggregations.total.buckets as Buckets).map((b) => ({
            action: b.key,
            count: b.doc_count,
          })),
          // every type in every bucket, 0 included: a missing point would bridge the gap
          points: (
            body.aggregations.time.buckets as Array<{ key: number; a: { buckets: Buckets } }>
          ).flatMap((t) =>
            (body.aggregations.total.buckets as Buckets).map(({ key }) => ({
              t: t.key,
              action: key,
              count: t.a.buckets.find((b) => b.key === key)?.doc_count ?? 0,
            }))
          ),
        };
        return response.ok({ body: out });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/sessions`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          min_searches: schema.number({ defaultValue: 0, min: 0, max: 1000 }),
          event: eventSchema,
          sort: schema.oneOf(
            [schema.literal('start'), schema.literal('duration_ms'), schema.literal('searches')],
            { defaultValue: 'start' }
          ),
          direction: schema.oneOf([schema.literal('asc'), schema.literal('desc')], {
            defaultValue: 'desc',
          }),
          page: schema.number({ defaultValue: 0, min: 0 }),
          size: schema.number({ defaultValue: 50, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { page, size, sort, direction, ...f } = request.query;
        const { sessions, truncated } = await listSessions(os, await readIndices(os), f);
        const key = (s: SessionRow) => (sort === 'start' ? Date.parse(s.start) : s[sort]);
        sessions.sort((a, b) => (direction === 'asc' ? 1 : -1) * (key(a) - key(b)));
        const durations = sessions.map((s) => s.duration_ms);
        const result: SessionListResponse = {
          total: sessions.length,
          truncated,
          min_duration_ms: durations.length ? Math.min(...durations) : null,
          median_duration_ms: median(durations),
          max_duration_ms: durations.length ? Math.max(...durations) : null,
          median_searches: median(sessions.map((s) => s.searches)),
          sessions: sessions.slice(page * size, (page + 1) * size),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/diversity`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          event: eventSchema,
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        return response.ok({
          body: await diversity(os, await readIndices(os), request.query),
        });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/discovery`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          event: schema.string({ minLength: 1, maxLength: 200 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        return response.ok({
          body: await discovery(os, await readIndices(os), request.query),
        });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/journeys`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          preset: schema.oneOf([schema.literal('search'), schema.literal('full')], {
            defaultValue: 'search',
          }),
          mode: schema.oneOf(
            [schema.literal('exact'), schema.literal('compressed'), schema.literal('abstract')],
            { defaultValue: 'compressed' }
          ),
          cohort: schema.oneOf(
            [schema.literal('all'), schema.literal('with'), schema.literal('without')],
            { defaultValue: 'all' }
          ),
          conversion: eventSchema,
          min_searches: schema.number({ defaultValue: 1, min: 0, max: 1000 }),
          top: schema.number({ defaultValue: 20, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        return response.ok({ body: await journeys(os, await readIndices(os), request.query) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/attribution`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          model_version: schema.string({ defaultValue: '', maxLength: 200 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        return response.ok({ body: await attribution(os, await readIndices(os), request.query) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/attribution/queries`,
      validate: {
        query: schema.object({
          from: schema.string(),
          to: schema.string(),
          model_version: schema.string({ minLength: 1, maxLength: 200 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        return response.ok({ body: await attributionQueries(os, ix, request.query) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/attribution/sessions`,
      validate: {
        query: schema.object({
          from: schema.string(),
          to: schema.string(),
          model_version: schema.string({ minLength: 1, maxLength: 200 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        return response.ok({ body: await attributionSessions(os, ix, request.query) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/attribution/examples`,
      validate: {
        query: schema.object({
          from: schema.string(),
          to: schema.string(),
          model_version: schema.string({ minLength: 1, maxLength: 200 }),
          query: schema.string({ maxLength: 1000 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        return response.ok({ body: await attributionExamples(os, ix, request.query) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/sessions/{id}`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const body = {
          size: SESSION_DOCS,
          track_total_hits: true,
          sort: [{ timestamp: 'asc' }],
          query: { term: { session_id: request.params.id } },
        };
        const events = await searchHits<SessionEvent>(os, ix.events, body);
        const qids = [...new Set(events.hits.flatMap((h) => h._source.query_id ?? []))];
        const queries = qids.length
          ? await searchHits<SessionQueryDoc>(os, ix.queries, {
              ...body,
              query: { terms: { query_id: qids } },
            })
          : { total: { value: 0 }, hits: [] };
        const journey = sessionJourney(
          queries.hits.map((h) => h._source),
          events.hits.map((h) => h._source)
        );
        const result: SessionDetailResponse = {
          session_id: request.params.id,
          truncated: queries.total.value > SESSION_DOCS || events.total.value > SESSION_DOCS,
          ...journey,
          attribution: sessionAttribution(
            await sessionAttributionDocs(os, ix, request.params.id),
            journey.searches
          ),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // how many queries were searched how often, over a time range: the input for query segments
  router.get(
    {
      path: `${API_BASE}/segments/frequencies`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { from, to } = request.query;
        const { counts, approximate } = await queryFrequencies(os, await readIndices(os), from, to);
        const out: FrequencyResponse = { counts, approximate };
        return response.ok({ body: out });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/searches`,
      validate: {
        query: schema.object({
          q: schema.string({ defaultValue: '' }),
          client: schema.string({ defaultValue: '' }),
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          segment: segmentSchema,
          event: eventSchema,
          page: schema.number({ defaultValue: 0, min: 0 }),
          size: schema.number({ defaultValue: 50, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const { page, size, ...filters } = request.query;
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const segments = await segmentLookup(os, ix, filters);
        const hits = await searchHits<QueryDoc>(os, ix.queries, {
          from: page * size,
          size,
          track_total_hits: true,
          sort: [{ timestamp: 'desc' }],
          query: segments.query,
        });
        const docs = hits.hits.map((h) => h._source);
        const events = await summarizeEvents(
          os,
          ix,
          docs.map((d) => d.query_id)
        );
        const judgments = await loadJudgments(
          os,
          ix,
          docs.map((d) => d.user_query ?? '')
        );
        const { ndcg_cutoff: cutoff } = await readGeneral(os);
        const searches = docs.map((d) => ({
          ...toRow(d, events.get(d.query_id), relevances(d, judgments), cutoff),
          segment: segments.of(d.user_query ?? ''),
        }));
        const result: SearchListResponse = {
          total: hits.total.value,
          searches,
          page_mrr: meanReciprocalRank(searches),
          page_ndcg: mean(searches.map((x) => x.ndcg)),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/searches/{id}`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      const { id } = request.params;
      try {
        const ix = await readIndices(os);
        const found = await searchHits<QueryDoc>(os, ix.queries, {
          size: 1,
          query: { term: { query_id: id } },
        });
        const doc: QueryDoc | undefined = found.hits[0]?._source;
        if (!doc) return response.notFound({ body: { message: `no search ${id}` } });
        const eventHits = await searchHits<UbiEvent>(os, ix.events, {
          size: 1000,
          sort: [{ timestamp: 'asc' }],
          query: { term: { query_id: id } },
        });
        const events = eventHits.hits.map((h) => h._source);
        const positions = events
          .filter((e) => e.action_name === 'click')
          .map(
            (e) =>
              clickRank(
                e.event_attributes?.position?.ordinal,
                e.event_attributes?.object?.object_id,
                doc.query_response_hit_ids
              ) ?? 0
          );
        const actions: Record<string, number> = {};
        for (const e of events) actions[e.action_name] = (actions[e.action_name] ?? 0) + 1;
        const judgments = await loadJudgments(os, ix, [doc.user_query ?? '']);
        const rel = relevances(doc, judgments);
        const result: SearchDetailResponse = {
          search: toRow(doc, { positions, actions }, rel, (await readGeneral(os)).ndcg_cutoff),
          query: doc.query ?? '',
          hit_ids: doc.query_response_hit_ids ?? [],
          judgments: judgmentsOf(doc, judgments),
          events,
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  const filterSchema = {
    q: schema.string({ defaultValue: '' }),
    client: schema.string({ defaultValue: '' }),
    from: schema.string({ defaultValue: 'now-30d' }),
    to: schema.string({ defaultValue: 'now' }),
    segment: segmentSchema,
    event: eventSchema,
    id: schema.string({ defaultValue: '', maxLength: 20000 }), // comma-separated query_ids
  };

  router.get(
    { path: `${API_BASE}/judge/unjudged`, validate: { query: schema.object(filterSchema) } },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const judge = await readSection<JudgeSettings>(os, 'judge', DEFAULT_JUDGE_SETTINGS);
        if (!judge.enabled) return response.badRequest({ body: { message: 'the judge is off' } });
        const c = await unjudged(os, await readIndices(os), request.query);
        const body: UnjudgedCount = {
          pairs: c.pairs.length,
          queries: new Set(c.pairs.map((p) => p.query)).size,
          searches: c.searches,
          no_document: c.noDocument,
        };
        return response.ok({ body });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.post(
    {
      path: `${API_BASE}/judge`,
      validate: {
        body: schema.object({
          filters: schema.object(filterSchema),
          limit: schema.number({ min: 1, max: 100 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const judge = await readSection<JudgeSettings>(os, 'judge', DEFAULT_JUDGE_SETTINGS);
        const problems = validateJudgeSettings(judge);
        if (!judge.enabled) problems.unshift('the judge is off');
        if (problems.length) return response.badRequest({ body: { message: problems.join('; ') } });
        const apiKey =
          (await readStoredKeys(os))[judge.provider as KeyedProvider] ??
          process.env[JUDGE_API_KEY_ENV];
        // an OpenAI-compatible server such as Ollama may need no key
        if (!apiKey && judge.provider !== 'openai')
          return response.badRequest({ body: { message: `no API key for ${judge.provider}` } });
        const ix = await readIndices(os);
        problems.push(...validateIndices(ix, true));
        if (problems.length) return response.badRequest({ body: { message: problems.join('; ') } });
        const c = await unjudged(os, ix, request.body.filters);
        const body = await judgePairs(
          os,
          ix,
          judge,
          apiKey,
          c.pairs.slice(0, request.body.limit),
          c.texts
        );
        body.remaining = c.pairs.length - body.judged - body.uncertain;
        return response.ok({ body });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );
}

interface Pair {
  query: string;
  id: string;
}

/** How often each query was searched over a time range: the input for query segments. */
async function queryFrequencies(os: OpenSearchClient, ix: Indices, from: string, to: string) {
  // shortcut: counts the 10000 most searched queries; rarer ones count as tail (approximate
  // is set). Upgrade to a composite aggregation if that matters.
  const { body }: { body: FrequencyAggs } = await os.search({
    index: ix.queries,
    body: {
      size: 0,
      query: { range: { timestamp: { gte: from, lte: to } } },
      aggs: { q: { terms: { field: 'user_query', size: 10000 } } },
    },
  });
  const byQuery = new Map<string, number>();
  for (const b of body.aggregations?.q.buckets ?? []) {
    if (b.key.trim()) byQuery.set(b.key, b.doc_count);
  }
  const byFreq = new Map<number, number>();
  for (const n of byQuery.values()) byFreq.set(n, (byFreq.get(n) ?? 0) + 1);
  return {
    byQuery,
    counts: [...byFreq].map(([freq, queries]): FrequencyCount => ({ freq, queries })),
    approximate: (body.aggregations?.q.sum_other_doc_count ?? 0) > 0,
  };
}

// shortcut: the event filter passes at most this many search ids (OpenSearch's default
// index.max_terms_count); past it the list asks for a shorter time range. Upgrade to a
// denormalised per-search action list on ubi_queries if that limit gets in the way.
const MAX_EVENT_SEARCHES = 65536;

interface QueryIdAggs {
  aggregations: {
    ids: { buckets: Array<{ key: { id: string } }>; after_key?: Record<string, string> };
  };
}

/** query_ids of the searches with an event of this action (events can't precede their search). */
async function queryIdsWithEvent(os: OpenSearchClient, ix: Indices, action: string, from: string) {
  const ids: string[] = [];
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: QueryIdAggs } = await os.search({
      index: ix.events,
      body: {
        size: 0,
        query: {
          bool: {
            filter: [{ term: { action_name: action } }, { range: { timestamp: { gte: from } } }],
          },
        },
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [{ id: { terms: { field: 'query_id' } } }],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    for (const b of buckets) ids.push(b.key.id);
    if (ids.length > MAX_EVENT_SEARCHES)
      throw Object.assign(
        new Error(
          `more than ${MAX_EVENT_SEARCHES} searches have a ${action} event: shorten the time range`
        ),
        { statusCode: 400 }
      );
    after = buckets.length ? next : undefined;
  } while (after);
  return ids;
}

// shortcut: the session list considers the newest MAX_SESSIONS sessions in the time range;
// narrow the range to reach older ones. A session's detail reads at most SESSION_DOCS searches
// and SESSION_DOCS events.
const MAX_SESSIONS = 5000;
const SESSION_DOCS = 5000;
// sessions whose numbers one request computes: with up to 50 action buckets each, it stays under
// OpenSearch's default search.max_buckets (65535)
const SESSION_BATCH = 1000;

interface SessionPickAggs {
  aggregations?: { s: { sum_other_doc_count: number; buckets: Array<{ key: string }> } };
}

interface SessionAggs {
  aggregations?: {
    s: {
      buckets: Array<{
        key: string;
        first: { value_as_string: string };
        last: { value_as_string: string };
        searches: { doc_count: number };
        actions: { buckets: Array<{ key: string; doc_count: number }> };
      }>;
    };
  };
}

interface SessionIdAggs {
  aggregations: {
    ids: {
      buckets: Array<{ key: { id: string }; doc_count: number }>;
      after_key?: Record<string, string>;
    };
  };
}

/** session_ids with at least `min` docs matching `query` in the index; exact, by paging. */
async function sessionsWith(os: OpenSearchClient, index: string, query: object, min: number) {
  const ids: string[] = [];
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: SessionIdAggs } = await os.search({
      index,
      body: {
        size: 0,
        query,
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [{ id: { terms: { field: 'session_id' } } }],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    for (const b of buckets) if (b.doc_count >= min) ids.push(b.key.id);
    if (ids.length > MAX_EVENT_SEARCHES)
      throw Object.assign(
        new Error(`more than ${MAX_EVENT_SEARCHES} sessions match: shorten the time range`),
        { statusCode: 400 }
      );
    after = buckets.length ? next : undefined;
  } while (after);
  return ids;
}

/*
 * The UBI spec puts session_id on events only: a search record joins its session through its
 * events, which carry the same query_id. A session_id on a search record is not read.
 */

/** query_id -> session_id, from the events of these sessions. */
async function querySessions(os: OpenSearchClient, ix: Indices, sessions: string[]) {
  const qs: Record<string, string> = {};
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: SessionIdAggs } = await os.search({
      index: ix.events,
      body: {
        size: 0,
        query: {
          bool: {
            filter: [{ terms: { session_id: sessions } }, { exists: { field: 'query_id' } }],
          },
        },
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [
                { q: { terms: { field: 'query_id' } } },
                { id: { terms: { field: 'session_id' } } },
              ],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    for (const b of buckets) qs[(b.key as unknown as { q: string }).q] ??= b.key.id;
    after = buckets.length ? next : undefined;
  } while (after);
  return qs;
}

/** Docs of these sessions: an event by its session_id, a search record by its query_id. */
const inSessions = (sessions: string[], qids: string[]) => ({
  bool: {
    should: [
      {
        bool: {
          filter: [{ terms: { session_id: sessions } }, { exists: { field: 'action_name' } }],
        },
      },
      ...(qids.length ? [{ terms: { query_id: qids } }] : []),
    ],
    minimum_should_match: 1,
  },
});

// a doc's session: an event's own session_id; a search record's through its query_id (null: none)
const SESSION_KEY = `if (doc.containsKey('action_name') && doc['action_name'].size() > 0) {
    return doc['session_id'].size() > 0 ? doc['session_id'].value : null;
  }
  return doc['query_id'].size() > 0 ? params.qs.get(doc['query_id'].value) : null;`;

/** A terms aggregation with one bucket per listed session, search records joined. */
const sessionTerms = (sessions: string[], qs: Record<string, string>) => ({
  script: { source: SESSION_KEY, params: { qs } },
  size: sessions.length,
  shard_size: sessions.length, // every shard returns every listed session: exact numbers
});

/** A batch of sessions: the filter for their docs and the aggregation that splits them. */
async function sessionBatch(os: OpenSearchClient, ix: Indices, sessions: string[]) {
  const qs = await querySessions(os, ix, sessions);
  return { filter: inSessions(sessions, Object.keys(qs)), terms: sessionTerms(sessions, qs) };
}

/** Sessions with at least `min` search records matching `query`, joined through their events. */
async function searchSessions(os: OpenSearchClient, ix: Indices, query: object, min: number) {
  const counts = new Map<string, number>();
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: SessionIdAggs } = await os.search({
      index: ix.queries,
      body: {
        size: 0,
        query,
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [{ id: { terms: { field: 'query_id' } } }],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    const qids = buckets.map((b) => b.key.id);
    if (qids.length) {
      const { body: ev } = await os.search({
        index: ix.events,
        body: {
          size: 0,
          query: {
            bool: { filter: [{ terms: { query_id: qids } }, { exists: { field: 'session_id' } }] },
          },
          aggs: {
            q: {
              terms: { field: 'query_id', size: qids.length },
              aggs: { s: { terms: { field: 'session_id', size: 1 } } },
            },
          },
        },
      });
      for (const e of ev.aggregations.q.buckets as Array<{
        s: { buckets: Array<{ key: string }> };
      }>) {
        const id = e.s.buckets[0]?.key;
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    if (counts.size > MAX_EVENT_SEARCHES)
      throw Object.assign(
        new Error(`more than ${MAX_EVENT_SEARCHES} sessions match: shorten the time range`),
        { statusCode: 400 }
      );
    after = buckets.length ? next : undefined;
  } while (after);
  return [...counts].filter(([, n]) => n >= min).map(([id]) => id);
}

/** Sessions with activity in the time range, newest first, from queries and events together. */
async function listSessions(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; min_searches: number; event: string }
) {
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  // filters pick their sessions over the whole range first, so the newest-sessions cap below
  // only limits how many matching sessions are listed, not which ones are found
  const filter: object[] = [inRange];
  for (const ids of [
    f.min_searches > 0 ? await searchSessions(os, ix, inRange, f.min_searches) : null,
    f.event
      ? await sessionsWith(
          os,
          ix.events,
          { bool: { filter: [inRange, { term: { action_name: f.event } }] } },
          1
        )
      : null,
  ])
    if (ids) filter.push({ terms: { session_id: ids } });
  // pass 1 picks the newest sessions; their numbers come from pass 2, because a terms
  // aggregation's per-shard candidates can miss part of a session's docs
  const index = `${ix.queries},${ix.events}`;
  const { body: picked }: { body: SessionPickAggs } = await os.search({
    index: ix.events, // sessions are the events'
    body: {
      size: 0,
      query: { bool: { filter } },
      aggs: {
        s: {
          terms: { field: 'session_id', size: MAX_SESSIONS, order: { last: 'desc' } },
          aggs: { last: { max: { field: 'timestamp' } } },
        },
      },
    },
  });
  const ids = (picked.aggregations?.s.buckets ?? []).map((b) => b.key);
  const sessions: SessionRow[] = [];
  for (let i = 0; i < ids.length; i += SESSION_BATCH) {
    const batch = ids.slice(i, i + SESSION_BATCH);
    const of = await sessionBatch(os, ix, batch);
    const { body }: { body: SessionAggs } = await os.search({
      index,
      body: {
        size: 0,
        query: { bool: { filter: [inRange, of.filter] } },
        aggs: {
          s: {
            terms: of.terms,
            aggs: {
              first: { min: { field: 'timestamp' } },
              last: { max: { field: 'timestamp' } },
              // query docs have no action_name: searches count from the queries index, so
              // installations that log no "search" event still get them
              searches: { filter: { bool: { must_not: { exists: { field: 'action_name' } } } } },
              actions: { terms: { field: 'action_name', size: 50 } },
            },
          },
        },
      },
    });
    for (const b of body.aggregations?.s.buckets ?? [])
      sessions.push({
        session_id: b.key,
        start: b.first.value_as_string,
        end: b.last.value_as_string,
        duration_ms: Date.parse(b.last.value_as_string) - Date.parse(b.first.value_as_string),
        searches: b.searches.doc_count,
        actions: Object.fromEntries(b.actions.buckets.map((a) => [a.key, a.doc_count])),
      });
  }
  return { sessions, truncated: (picked.aggregations?.s.sum_other_doc_count ?? 0) > 0 };
}

// per session: its searches with a result list in time order (query_id breaks ties), each
// against the session's earlier searches; runs in the cluster, so product ids never leave it
const DIVERSITY_STEPS = {
  scripted_metric: {
    init_script: 'state.q = []',
    map_script: `if (doc['query_response_hit_ids'].size() > 0) {
        state.q.add([doc['timestamp'].value.toInstant().toEpochMilli(), doc['query_id'].value,
          new ArrayList(doc['query_response_hit_ids'])]);
      }`,
    combine_script: 'return state.q',
    reduce_script: `def all = []; for (s in states) { all.addAll(s); }
      all.sort((a, b) -> a[0] == b[0] ? a[1].compareTo(b[1]) : Long.compare(a[0], b[0]));
      def seen = new HashSet(); def prev = null; def out = [];
      for (q in all) {
        def cur = new HashSet(q[2]); def fresh = 0;
        for (x in cur) { if (!seen.contains(x)) { fresh++; } }
        def jac = null;
        if (prev != null) {
          def inter = new HashSet(cur); inter.retainAll(prev);
          def uni = new HashSet(cur); uni.addAll(prev);
          jac = uni.size() == 0 ? 0.0 : (double) inter.size() / uni.size();
        }
        out.add(['size': cur.size(), 'new': fresh, 'jaccard_prev': jac]);
        seen.addAll(cur); prev = cur;
      }
      return out`,
  },
};

/** Result diversity of the sessions with 2+ searches in a time range. */
async function diversity(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; event: string }
): Promise<DiversityResponse> {
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  // shortcut: sessionsWith refuses past 65536 sessions; batch the id scan to cover more
  const ids = await searchSessions(os, ix, inRange, 2);
  const sessions: Array<{ id: string; steps: DiversityStep[]; has: boolean }> = [];
  for (let i = 0; i < ids.length; i += SESSION_BATCH) {
    const batch = ids.slice(i, i + SESSION_BATCH);
    const joined = await sessionBatch(os, ix, batch);
    const of = { bool: { filter: [inRange, joined.filter] } };
    const perSession = (aggs: object) => ({ s: { terms: joined.terms, aggs } });
    const { body } = await os.search({
      index: ix.queries,
      body: { size: 0, query: of, aggs: perSession({ steps: DIVERSITY_STEPS }) },
    });
    const has = new Set<string>();
    if (f.event) {
      const { body: ev } = await os.search({
        index: ix.events,
        body: {
          size: 0,
          query: { bool: { filter: [...of.bool.filter, { term: { action_name: f.event } }] } },
          aggs: perSession({}),
        },
      });
      for (const b of ev.aggregations.s.buckets as Array<{ key: string }>) has.add(b.key);
    }
    for (const b of body.aggregations.s.buckets as Array<{
      key: string;
      steps: { value: DiversityStep[] };
    }>)
      sessions.push({ id: b.key, steps: b.steps.value, has: has.has(b.key) });
  }
  return diversityReport(sessions, f.event);
}

// per session: for each event (e.g. purchase) on a product, which of the session's earlier
// searches first returned that product. Reads both indices: query docs carry the result list
// (a field only the queries index maps), event docs the product id.
const DISCOVERY_ROWS = {
  scripted_metric: {
    init_script: 'state.q = []; state.e = []',
    map_script: `long ts = doc['timestamp'].value.toInstant().toEpochMilli();
      if (doc.containsKey('query_response_hit_ids')) {
        state.q.add([ts, doc['query_id'].size() > 0 ? doc['query_id'].value : '',
          new ArrayList(doc['query_response_hit_ids'])]);
      } else if (doc['event_attributes.object.object_id'].size() > 0) {
        state.e.add([ts, doc['event_attributes.object.object_id'].value]);
      }`,
    combine_script: 'return state',
    reduce_script: `def q = []; def e = [];
      for (s in states) { q.addAll(s.q); e.addAll(s.e); }
      q.sort((a, b) -> a[0] == b[0] ? a[1].compareTo(b[1]) : Long.compare(a[0], b[0]));
      def out = [];
      for (ev in e) {
        int before = 0; def first = null; def ms = null;
        for (s in q) {
          if (s[0] >= ev[0]) { break; } // only strictly earlier searches
          before++;
          if (first == null && s[2].contains(ev[1])) { first = before; ms = ev[0] - s[0]; }
        }
        out.add(['before': before, 'first': first, 'ms': ms]);
      }
      return out`,
  },
};

/** Where the products of an event (e.g. purchase) in a time range were first returned by search. */
async function discovery(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; event: string }
): Promise<DiscoveryResponse> {
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  const ids = await sessionsWith(
    os,
    ix.events,
    { bool: { filter: [inRange, { term: { action_name: f.event } }] } },
    1
  );
  const rows: DiscoveryRow[] = [];
  for (let i = 0; i < ids.length; i += SESSION_BATCH) {
    const batch = ids.slice(i, i + SESSION_BATCH);
    const of = await sessionBatch(os, ix, batch);
    const { body } = await os.search({
      index: `${ix.queries},${ix.events}`,
      body: {
        size: 0,
        query: {
          bool: {
            filter: [inRange, of.filter],
            // the session's searches (no action_name) and its events of this action
            should: [
              { bool: { must_not: { exists: { field: 'action_name' } } } },
              { term: { action_name: f.event } },
            ],
            minimum_should_match: 1,
          },
        },
        aggs: {
          s: {
            terms: of.terms,
            aggs: { rows: DISCOVERY_ROWS },
          },
        },
      },
    });
    for (const b of body.aggregations.s.buckets as Array<{ rows: { value: DiscoveryRow[] } }>)
      rows.push(...b.rows.value);
  }
  return discoveryReport(rows);
}

// per session: its actions in time order (timestamp, then action, then query_id: a tie-break, not
// an observed order). Searches come from the queries index; copies of them in the events index
// are left out. A click timed by its search (Coveo) joins a click group right after that search.
const JOURNEY_SEQ = {
  scripted_metric: {
    init_script: 'state.d = []',
    map_script: `long ts = doc['timestamp'].value.toInstant().toEpochMilli();
      String q = doc['query_id'].size() > 0 ? doc['query_id'].value : '';
      if (doc.containsKey('query_response_hit_ids')) {
        state.d.add([ts, 'search', q, '', 'q']);
      } else {
        String o = doc.containsKey('event_attributes.timestamp_origin')
          && doc['event_attributes.timestamp_origin'].size() > 0
          ? doc['event_attributes.timestamp_origin'].value : '';
        state.d.add([ts, doc['action_name'].size() > 0 ? doc['action_name'].value : '(none)', q, o, 'e']);
      }`,
    combine_script: 'return state.d',
    reduce_script: `def d = []; for (s in states) { d.addAll(s); }
      long start = Long.MAX_VALUE; for (x in d) { long t = (long) x[0]; if (t < start) { start = t; } }
      def ex = [:]; def kept = []; def groups = [:]; boolean proxy = false;
      for (x in d) {
        String a = x[1];
        if (x[4] == 'e' && a == 'search') { ex['search (copy of a query)'] = ex.getOrDefault('search (copy of a query)', 0) + 1; continue; }
        if (!params.keep.contains(a)) { ex[a] = ex.getOrDefault(a, 0) + 1; continue; }
        if (a == 'click' && x[3] == 'query_timestamp_proxy' && x[2] != '') {
          groups[x[2]] = groups.getOrDefault(x[2], 0) + 1; proxy = true; continue;
        }
        kept.add(x);
      }
      kept.sort((a, b) -> a[0] != b[0] ? Long.compare(a[0], b[0])
        : (a[1] != b[1] ? a[1].compareTo(b[1]) : a[2].compareTo(b[2])));
      boolean tied = false; def seq = [];
      for (int i = 0; i < kept.size(); i++) {
        def x = kept.get(i);
        if (i > 0 && kept.get(i - 1)[0] == x[0]) { tied = true; }
        seq.add([x[1], 1]);
        if (x[1] == 'search' && x[4] == 'q' && groups.containsKey(x[2])) { seq.add(['click', groups.remove(x[2])]); }
      }
      for (g in groups.values()) { ex['click (its search not in the session)'] = ex.getOrDefault('click (its search not in the session)', 0) + g; }
      return ['start': start, 'tied': tied, 'proxy': proxy, 'seq': seq, 'ex': ex]`,
  },
};

/** Conversion events in a range that no path can show: no session, and whether their search exists. */
async function conversionCheck(
  os: OpenSearchClient,
  ix: Indices,
  inRange: object,
  action: string
): Promise<ConversionCheck> {
  const noSession = { bool: { must_not: { exists: { field: 'session_id' } } } };
  const { body } = await os.search({
    index: ix.events,
    body: {
      size: 0,
      track_total_hits: true,
      query: { bool: { filter: [inRange, { term: { action_name: action } }] } },
      aggs: {
        orphan: {
          filter: noSession,
          // shortcut: checks up to 10000 distinct query ids; enough for a warning
          aggs: { q: { terms: { field: 'query_id', size: 10000 } } },
        },
      },
    },
  });
  const qids = (body.aggregations.orphan.q.buckets as Array<{ key: string }>).map((b) => b.key);
  let linked = 0;
  if (qids.length) {
    const { body: found } = await os.search({
      index: ix.queries,
      body: {
        size: 0,
        query: { terms: { query_id: qids } },
        aggs: { q: { terms: { field: 'query_id', size: qids.length } } },
      },
    });
    const hit = new Set((found.aggregations.q.buckets as Array<{ key: string }>).map((b) => b.key));
    linked = (body.aggregations.orphan.q.buckets as Array<{ key: string; doc_count: number }>)
      .filter((b) => hit.has(b.key))
      .reduce((a, b) => a + b.doc_count, 0);
  }
  return {
    total: body.hits.total.value,
    no_session: body.aggregations.orphan.doc_count,
    no_session_linked: linked,
  };
}

/** Action paths of the sessions starting in a time range. */
async function journeys(
  os: OpenSearchClient,
  ix: Indices,
  f: {
    from: string;
    to: string;
    preset: keyof typeof JOURNEY_PRESETS;
    mode: 'exact' | 'compressed' | 'abstract';
    cohort: JourneyCohort;
    conversion: string;
    min_searches: number;
    top: number;
  }
): Promise<JourneyReport & { from_ms: number }> {
  const index = `${ix.queries},${ix.events}`;
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  // sessions with activity in the range; those that started earlier are dropped once read whole
  const ids = await sessionsWith(os, ix.events, inRange, 1);
  const { body: first } = await os.search({
    index,
    body: { size: 0, query: inRange, aggs: { from: { min: { field: 'timestamp' } } } },
  });
  // the range's start as a time: the earliest doc in it is a safe lower bound for "starts in it"
  const fromMs: number = first.aggregations.from.value ?? 0;
  const raw: RawJourney[] = [];
  for (let i = 0; i < ids.length; i += SESSION_BATCH) {
    const batch = ids.slice(i, i + SESSION_BATCH);
    const of = await sessionBatch(os, ix, batch);
    const { body } = await os.search({
      index,
      body: {
        size: 0,
        query: of.filter, // whole sessions: never cut at the range's edge
        aggs: {
          s: {
            terms: of.terms,
            aggs: {
              j: {
                scripted_metric: {
                  ...JOURNEY_SEQ.scripted_metric,
                  params: {
                    keep: [...JOURNEY_PRESETS[f.preset], ...(f.conversion ? [f.conversion] : [])],
                  },
                },
              },
            },
          },
        },
      },
    });
    for (const b of body.aggregations.s.buckets as Array<{
      key: string;
      j: { value: Omit<RawJourney, 'id'> };
    }>)
      raw.push({ id: b.key, ...b.j.value });
  }
  return {
    from_ms: fromMs,
    ...(f.conversion
      ? { conversion_check: await conversionCheck(os, ix, inRange, f.conversion) }
      : {}),
    ...journeyReport(raw, {
      from: fromMs,
      mode: f.mode,
      cohort: f.cohort,
      conversion: f.conversion,
      min_searches: f.min_searches,
      top: f.top,
    }),
  };
}

/** The segment of each query over the filters' time range, and the query clause for a segment. */
async function segmentLookup(os: OpenSearchClient, ix: Indices, f: SearchFilters) {
  const { byQuery, counts } = await queryFrequencies(os, ix, f.from, f.to);
  const t = segmentThresholds(counts, await readSegments(os));
  const of = (q: string) => segmentOf(byQuery.get(q) ?? 0, t);
  const inSegment = (seg: Segment) => [...byQuery.keys()].filter((q) => of(q) === seg);
  const filter: object[] = searchFilter(f);
  const mustNot: object[] = [];
  // queries outside the counted ones are tail, so tail is "neither head nor torso"
  if (f.segment === 'tail')
    mustNot.push({ terms: { user_query: [...inSegment('head'), ...inSegment('torso')] } });
  else if (f.segment) filter.push({ terms: { user_query: inSegment(f.segment) } });
  if (f.event)
    filter.push({ terms: { query_id: await queryIdsWithEvent(os, ix, f.event, f.from) } });
  return { of, query: { bool: { filter, must_not: mustNot } } };
}

/**
 * Unjudged (query, result) pairs of the searches matching the filters, newest search first,
 * and the text the judge reads for each result. Pairs whose result is not in the documents
 * index are only counted: there is nothing to judge.
 */
async function unjudged(os: OpenSearchClient, ix: Indices, filters: SearchFilters) {
  // shortcut: scans the newest 10000 matching searches; page with search_after for more
  const hits = await searchHits<QueryDoc>(os, ix.queries, {
    size: 10000,
    sort: [{ timestamp: 'desc' }],
    query: (await segmentLookup(os, ix, filters)).query,
    _source: ['user_query', 'query_response_hit_ids'],
  });
  const docs = hits.hits.map((h) => h._source);
  const judgments = await loadJudgments(
    os,
    ix,
    docs.map((d) => d.user_query ?? ''),
    true
  );
  const seen = new Set<string>();
  const candidates: Pair[] = [];
  for (const d of docs) {
    const query = d.user_query ?? '';
    for (const id of d.query_response_hit_ids ?? []) {
      const key = `${query}\u0000${id}`;
      if (id == null || !query || seen.has(key) || judgments.get(query)?.has(id)) continue;
      seen.add(key);
      candidates.push({ query, id });
    }
  }
  const texts = await documentTexts(os, ix, [...new Set(candidates.map((p) => p.id))]);
  const pairs = candidates.filter((p) => texts.has(p.id));
  return { pairs, texts, searches: docs.length, noDocument: candidates.length - pairs.length };
}

const DOC_BATCH = 10000; // index.max_result_window caps one page

/** object id -> "field: value · field: value" from the documents index; missing ids absent. */
async function documentTexts(os: OpenSearchClient, s: Indices, ids: string[]) {
  const out = new Map<string, string>();
  // an empty index name would search every index
  if (!ids.length || !s.docs_index) return out;
  const fields = docsFields(s);
  const byId = s.docs_id_field === '_id';
  try {
    // batched: one terms query takes at most index.max_terms_count (65536) ids
    for (let i = 0; i < ids.length; i += DOC_BATCH) {
      const batch = ids.slice(i, i + DOC_BATCH);
      const res: {
        body: { hits: { hits: Array<{ _id: string; _source: Record<string, unknown> }> } };
      } = await os.search({
        index: s.docs_index,
        body: {
          size: batch.length,
          query: byId ? { ids: { values: batch } } : { terms: { [s.docs_id_field]: batch } },
          _source: byId ? fields : [...fields, s.docs_id_field],
        },
      });
      for (const h of res.body.hits.hits) {
        const id = byId ? h._id : String(sourceValue(h._source, s.docs_id_field));
        const parts = fields
          .map((f) => [f, sourceValue(h._source, f)] as const)
          .filter(([, v]) => v != null && v !== '')
          .map(([f, v]) => `${f}: ${[v].flat().join(', ')}`);
        if (parts.length) out.set(id, parts.join(' · '));
      }
    }
  } catch (e) {
    if (statusOf(e) !== 404) throw e; // no such index: every result counts as without document
  }
  return out;
}

const JUDGMENT_FIELDS = {
  user_query: { type: 'keyword' },
  object_id: { type: 'keyword' },
  relevance: { type: 'byte' },
  source: { type: 'keyword' },
  grade: { type: 'byte' },
  scale: { type: 'keyword' },
  provider: { type: 'keyword' },
  model: { type: 'keyword' },
  reason: { type: 'text' },
  confidence: { type: 'float' },
  judged_at: { type: 'date' },
};

/** Creates ubi_judgments, or adds the LLM fields to an existing one. */
async function ensureJudgmentsIndex(os: OpenSearchClient, index: string) {
  const { body: exists }: { body: boolean } = await os.indices.exists({ index });
  if (exists) await os.indices.putMapping({ index, body: { properties: JUDGMENT_FIELDS } });
  else
    await os.indices.create({
      index,
      body: { mappings: { properties: JUDGMENT_FIELDS } },
    });
}

/** Judges the pairs, one call per query, and stores every answer as an llm judgement. */
async function judgePairs(
  os: OpenSearchClient,
  ix: Indices,
  s: JudgeSettings,
  apiKey: string | undefined,
  pairs: Pair[],
  texts: Map<string, string>
): Promise<JudgeRunResult> {
  const result: JudgeRunResult = {
    judged: 0,
    uncertain: 0,
    failed: 0,
    remaining: 0,
    errors: [],
    items: [],
  };
  const byQuery = new Map<string, string[]>();
  for (const p of pairs) byQuery.set(p.query, [...(byQuery.get(p.query) ?? []), p.id]);
  await ensureJudgmentsIndex(os, ix.judgments);
  for (const [query, ids] of byQuery) {
    let graded: Graded[];
    try {
      graded = await judgeResults(
        s,
        apiKey,
        query,
        ids.map((id) => texts.get(id) ?? '')
      );
    } catch (e) {
      result.failed += ids.length;
      if (result.errors.length < 5) result.errors.push(`"${query}": ${messageOf(e)}`);
      continue;
    }
    const judgedAt = new Date().toISOString();
    const body = ids.flatMap((id, i) => {
      const g = graded[i];
      const doc = {
        user_query: query,
        object_id: id,
        source: 'llm',
        relevance: g.grade == null ? null : toRelevance(g.grade, s.scale),
        grade: g.grade,
        scale: s.scale,
        provider: s.provider,
        model: s.model,
        reason: g.reason,
        confidence: g.confidence,
        judged_at: judgedAt,
      };
      // one doc per (query, result), so judging again replaces it
      const _id = 'llm-' + createHash('sha1').update(`${query}\u0000${id}`).digest('hex');
      return [{ index: { _index: ix.judgments, _id } }, doc];
    });
    const { body: written }: { body: { errors: boolean } } = await os.bulk({
      body,
      refresh: 'wait_for',
    });
    if (written.errors) {
      result.failed += ids.length;
      if (result.errors.length < 5) result.errors.push(`"${query}": storing the judgements failed`);
      continue;
    }
    ids.forEach((id, i) =>
      result.items.push({
        query,
        document: texts.get(id) ?? id,
        grade: graded[i].grade,
        label: gradeLabel(s.scale, graded[i].grade),
        reason: graded[i].reason ?? '',
      })
    );
    const uncertain = graded.filter((g) => g.grade == null).length;
    result.uncertain += uncertain;
    result.judged += ids.length - uncertain;
  }
  return result;
}

/**
 * Re-runs a search's LTR rescore on the documents it showed, logging each feature, and splits
 * each score by feature when the model is linear. The scores are today's, not the user's.
 */
async function explainLtr(
  os: OpenSearchClient,
  ix: Indices,
  doc: QueryDoc
): Promise<LtrExplanationResponse> {
  const found = ltrRescoreOf(doc.query ?? '');
  if (!found) return { ltr: null };
  // UBI doesn't store the index searched: the replay needs the configured catalogue
  if (!ix.docs_index) return { ltr: null, needs_docs_index: found.model };
  const { body: stored } = await os.transport.request({
    method: 'GET',
    path: `/_ltr/_model/${encodeURIComponent(found.model)}`,
  });
  const m = (stored as { _source: LtrStoreModel })._source.model;
  const splitter = ltrSplitter(
    m.model.type,
    m.model.definition,
    m.model.feature_normalizers,
    m.feature_set.features.map((f) => f.name)
  );
  const inner = (found.rescore.query ?? {}) as Record<string, unknown>;

  const ids = (doc.query_response_hit_ids ?? []).filter((x): x is string => x != null);
  const byId = ix.docs_id_field === '_id';
  const res: {
    body: {
      hits: {
        hits: Array<{
          _id: string;
          _score: number;
          _source: Record<string, unknown>;
          fields?: { _ltrlog?: Array<{ f: Array<{ name: string; value?: number }> }> };
        }>;
      };
    };
  } = ids.length
    ? await os.search({
        index: ix.docs_index,
        body: {
          size: ids.length,
          query: byId ? { ids: { values: ids } } : { terms: { [ix.docs_id_field]: ids } },
          _source: byId ? false : [ix.docs_id_field],
          // the model's score alone, whatever weights the search gave the two stages
          rescore: {
            window_size: ids.length,
            query: { ...inner, query_weight: 0, rescore_query_weight: 1 },
          },
          ext: { ltr_log: { log_specs: { name: 'f', rescore_index: 0 } } },
        },
      })
    : { body: { hits: { hits: [] } } };

  const texts = await documentTexts(os, ix, ids);
  const scored = new Map(
    res.body.hits.hits.map((h) => [
      byId ? h._id : String(sourceValue(h._source, ix.docs_id_field)),
      h,
    ])
  );
  const hits = (doc.query_response_hit_ids ?? []).map((id, i) => {
    const h = id == null ? undefined : scored.get(id);
    const logged = (h?.fields?._ltrlog?.[0]?.f ?? []).map((f) => ({
      name: f.name,
      value: f.value ?? null,
    }));
    const features: LtrFeature[] =
      h && splitter.method
        ? splitter.split(logged, h._score)
        : logged.map((f) => ({ ...f, contribution: null }));
    const text = (id != null && texts.get(id)) || '';
    return { rank: i + 1, id: id ?? '—', text, score: h?._score ?? null, features };
  });
  return {
    ltr: {
      model: found.model,
      type: m.model.type,
      feature_set: m.feature_set.name,
      params: found.params,
      split: splitter.method !== null,
      method: splitter.method,
      base: splitter.method ? splitter.base : 0,
      unsplit_reason: splitter.method ? null : splitter.reason,
      mixed: Number(inner.query_weight ?? 1) !== 0,
      hits,
    },
  };
}

/** The attribution overview of one model version over the searches in a time range. */
async function attribution(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; model_version: string }
): Promise<AttributionReport> {
  const index = ix.attribution;
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  let versions: { buckets: Array<{ key: string }> };
  let schemas: { buckets: Array<{ key: number }> };
  try {
    const { body } = await os.search({
      index,
      body: {
        size: 0,
        query: inRange,
        aggs: {
          // most documents first: the default when none is asked for
          versions: { terms: { field: 'model_version', size: 50 } },
          schemas: { terms: { field: 'schema_version', size: 10 } },
        },
      },
    });
    ({ versions, schemas } = body.aggregations);
  } catch (e) {
    if (statusOf(e) === 404) return { status: 'missing', index };
    throw e;
  }
  // a pattern matching nothing, or nothing in the range, looks the same: no versions
  if (!versions.buckets.length) return { status: 'empty', index };
  const found = schemas.buckets.map((b) => b.key);
  if (found.some((v) => v !== ATTRIBUTION_SCHEMA_VERSION))
    return { status: 'unsupported', index, schema_versions: found };
  const names = versions.buckets.map((b) => b.key);
  const version = names.includes(f.model_version) ? f.model_version : names[0];
  const cardinality = { field: 'session_id', precision_threshold: ATTRIBUTION_PRECISION };
  const { body } = await os.search({
    index,
    body: {
      size: 0,
      query: { bool: { filter: [inRange, { term: { model_version: version } }] } },
      aggs: {
        sessions: { cardinality },
        converted: { sum: { field: 'last_search_credit' } },
        credit: { sum: { field: 'credit' } },
        earlier: {
          filter: { term: { last_search_credit: 0 } },
          aggs: { credit: { sum: { field: 'credit' } } },
        },
        // a converted session with a search before its last one: 2+ searches before the purchase
        multi: {
          filter: {
            bool: { filter: [{ term: { converted: true } }, { term: { last_search_credit: 0 } }] },
          },
          aggs: { sessions: { cardinality } },
        },
        falls: { filter: { range: { delta: { lt: 0 } } } },
        classes: {
          terms: { field: 'class', size: 50 },
          aggs: {
            credit: { sum: { field: 'credit' } },
            last: { sum: { field: 'last_search_credit' } },
          },
        },
      },
    },
  });
  return attributionReport(body.aggregations as AttributionAggs, {
    index,
    model_version: version,
    model_versions: names,
  });
}

/** A session's attribution documents; none while the tab is off or the index doesn't exist. */
async function sessionAttributionDocs(
  os: OpenSearchClient,
  ix: Indices,
  session: string
): Promise<AttributionDoc[]> {
  const features = await readSection<FeatureSettings>(os, 'features', DEFAULT_FEATURE_SETTINGS);
  if (!features.attribution) return [];
  try {
    const hits = await searchHits<AttributionDoc>(os, ix.attribution, {
      size: SESSION_DOCS,
      query: { term: { session_id: session } },
    });
    return hits.hits.map((h) => h._source);
  } catch (e) {
    // the Sessions tab must keep working without an attribution index
    if (statusOf(e) === 404) return [];
    throw e;
  }
}

const EXPLORE_ROWS = 10;

/** The sessions with most credit to a search before the last, and with the largest falls. */
async function attributionSessions(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; model_version: string }
): Promise<AttributionSessions> {
  const scope = [
    { range: { timestamp: { gte: f.from, lte: f.to } } },
    { term: { model_version: f.model_version } },
  ];
  const top = async (extra: object, sort: object) => {
    const hits = await searchHits<AttributionDoc>(os, ix.attribution, {
      size: EXPLORE_ROWS,
      _source: ['session_id', 'query_id', 'credit', 'delta'],
      query: { bool: { filter: [...scope, extra] } },
      sort: [sort, { query_id: 'asc' }],
      collapse: { field: 'session_id' }, // one row per session: its top search
    });
    return hits.hits.map(({ _source: d }): AttributionSessionRow => ({
      session_id: d.session_id,
      query_id: d.query_id,
      credit: d.credit,
      delta: d.delta,
    }));
  };
  return {
    assisted: await top(
      { bool: { filter: [{ term: { last_search_credit: 0 } }, { range: { credit: { gt: 0 } } }] } },
      { credit: 'desc' }
    ),
    friction: await top({ range: { delta: { lt: 0 } } }, { delta: 'asc' }),
  };
}

// shortcut: looks up at most this many searches of one query text; page through them if a
// query this frequent needs complete examples
const EXAMPLE_IDS = 10000;
const EXAMPLE_STEPS = 50; // scored searches read per example session

/** Converted sessions where a query's search got credit without being the last search. */
async function attributionExamples(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; model_version: string; query: string }
): Promise<AttributionExamples> {
  const range = { range: { timestamp: { gte: f.from, lte: f.to } } };
  const searches = await searchHits<{ query_id: string }>(os, ix.queries, {
    size: EXAMPLE_IDS,
    track_total_hits: EXAMPLE_IDS + 1,
    _source: ['query_id'],
    query: { bool: { filter: [range, { term: { user_query: f.query } }] } },
  });
  const ids = searches.hits.map((h) => h._source.query_id);
  const truncated = searches.total.value > ids.length;
  const empty = { query: f.query, sessions: 0, rows: [], truncated };
  if (!ids.length) return empty;
  const version = { term: { model_version: f.model_version } };
  // sessions whose last search has this text: last-search attribution already credits the query
  const ended = await searchHits<AttributionDoc>(os, ix.attribution, {
    size: EXAMPLE_IDS,
    _source: ['session_id'],
    query: {
      bool: {
        filter: [range, version, { terms: { query_id: ids } }, { term: { last_search_credit: 1 } }],
      },
    },
  });
  const res: {
    body: Hits<AttributionDoc> & { aggregations: { sessions: { value: number } } };
  } = await os.search({
    index: ix.attribution,
    body: {
      size: EXPLORE_ROWS,
      _source: ['session_id', 'credit'],
      query: {
        bool: {
          filter: [
            range,
            version,
            { terms: { query_id: ids } },
            { term: { last_search_credit: 0 } },
            { range: { credit: { gt: 0 } } },
          ],
          must_not: [{ terms: { session_id: ended.hits.map((h) => h._source.session_id) } }],
        },
      },
      sort: [{ credit: 'desc' }, { query_id: 'asc' }],
      collapse: { field: 'session_id' }, // a session that searched it twice is listed once
      aggs: { sessions: { cardinality: { field: 'session_id' } } },
    },
  });
  const top = res.body.hits.hits.map((h) => h._source);
  if (!top.length) return empty;
  // every scored search of those sessions, in order, with its text
  const all = await searchHits<AttributionDoc>(os, ix.attribution, {
    size: EXAMPLE_STEPS * top.length,
    _source: ['session_id', 'query_id', 'delta', 'credit'],
    query: { bool: { filter: [version, { terms: { session_id: top.map((d) => d.session_id) } }] } },
    sort: [{ timestamp: 'asc' }, { query_id: 'asc' }],
  });
  const ids2 = [...new Set(all.hits.map((h) => h._source.query_id))];
  const texts = await searchHits<{ query_id: string; user_query?: string }>(os, ix.queries, {
    size: ids2.length,
    _source: ['query_id', 'user_query'],
    query: { terms: { query_id: ids2 } },
    collapse: { field: 'query_id' },
  });
  const text = new Map(texts.hits.map((h) => [h._source.query_id, h._source.user_query ?? '']));
  const steps = new Map<string, AttributionStep[]>();
  for (const { _source: d } of all.hits) {
    const list = steps.get(d.session_id) ?? [];
    list.push({ query: text.get(d.query_id) ?? null, delta: d.delta, credit: d.credit });
    steps.set(d.session_id, list);
  }
  return {
    query: f.query,
    sessions: res.body.aggregations.sessions.value,
    truncated,
    rows: top.map((d) => ({
      session_id: d.session_id,
      credit: d.credit,
      steps: steps.get(d.session_id) ?? [],
    })),
  };
}

const CREDITED_CAP = 50000; // credited searches read for the query table
const CREDITED_PAGE = 5000;
const JOIN_BATCH = 1000;
const QUERY_ROWS = 500;

/** Credit per query text for one model version: credited searches joined to their user_query. */
async function attributionQueries(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; model_version: string }
): Promise<QueryContribution> {
  type Credited = Pick<AttributionDoc, 'query_id' | 'credit' | 'last_search_credit'>;
  const docs: Credited[] = [];
  let after: unknown[] | undefined;
  let total = 0;
  // only searches with credit either way: the others add nothing to the table
  const query = {
    bool: {
      filter: [
        { range: { timestamp: { gte: f.from, lte: f.to } } },
        { term: { model_version: f.model_version } },
        {
          bool: {
            should: [
              { range: { credit: { gt: 0 } } },
              { range: { last_search_credit: { gt: 0 } } },
            ],
          },
        },
      ],
    },
  };
  while (docs.length < CREDITED_CAP) {
    const page = await searchHits<Credited>(os, ix.attribution, {
      size: Math.min(CREDITED_PAGE, CREDITED_CAP - docs.length),
      track_total_hits: true,
      _source: ['query_id', 'credit', 'last_search_credit'],
      query,
      sort: [{ query_id: 'asc' }],
      ...(after ? { search_after: after } : {}),
    });
    total = page.total.value;
    docs.push(...page.hits.map((h) => h._source));
    if (page.hits.length === 0 || docs.length >= total) break;
    after = (page.hits[page.hits.length - 1] as { sort?: unknown[] }).sort;
  }
  const text = new Map<string, string>();
  const ids = [...new Set(docs.map((d) => d.query_id))];
  for (let i = 0; i < ids.length; i += JOIN_BATCH) {
    const batch = ids.slice(i, i + JOIN_BATCH);
    const hits = await searchHits<{ query_id: string; user_query?: string }>(os, ix.queries, {
      size: batch.length,
      _source: ['query_id', 'user_query'],
      query: { terms: { query_id: batch } },
      collapse: { field: 'query_id' }, // a query_id can be logged more than once
    });
    for (const h of hits.hits) text.set(h._source.query_id, h._source.user_query ?? '');
  }
  return queryContribution(docs, text, { limit: QUERY_ROWS, truncated: total > docs.length });
}
