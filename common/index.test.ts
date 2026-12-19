/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  clickRank,
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_INDICES,
  DEFAULT_JUDGE_SETTINGS,
  DEFAULT_SEGMENT_SETTINGS,
  judgePrompt,
  linearContributions,
  ltrRescoreOf,
  mean,
  meanReciprocalRank,
  median,
  ndcg,
  readGrades,
  readJevAnswers,
  scaleText,
  sourceValue,
  segmentSummaries,
  segmentThresholds,
  sessionJourney,
  toRelevance,
  validateGeneralSettings,
  ubiIndexNames,
  validateIndices,
  validateJudgeSettings,
  validateSegmentSettings,
  diversityReport,
  DiversityStep,
  discoveryReport,
  journeyPath,
  journeyReport,
  RawJourney,
  attributionReport,
  AttributionAggs,
  undervaluedClasses,
  sessionAttribution,
  AttributionDoc,
  queryContribution,
} from '.';

describe('validateGeneralSettings', () => {
  it('accepts defaults and date math, rejects the rest', () => {
    expect(validateGeneralSettings(DEFAULT_GENERAL_SETTINGS)).toEqual([]);
    expect(
      validateGeneralSettings({
        default_range: 'now-7d',
        page_size: 100,
        ndcg_cutoff: 5,
        conversion_event: 'apply',
      })
    ).toEqual([]);
    expect(
      validateGeneralSettings({
        default_range: 'last week',
        page_size: 7,
        ndcg_cutoff: 0,
        conversion_event: 'add to cart',
      })
    ).toHaveLength(4);
    expect(validateGeneralSettings({ ...DEFAULT_GENERAL_SETTINGS, ndcg_cutoff: 2.5 })).toHaveLength(
      1
    );
  });
});

describe('confidence threshold', () => {
  it('is checked for Jev only', () => {
    const bad = { ...DEFAULT_JUDGE_SETTINGS, enabled: true, min_confidence: 1.5 };
    expect(validateJudgeSettings(bad)).toEqual([]);
    expect(validateJudgeSettings({ ...bad, provider: 'typesafe', model: 'jev-1.14.0' })).toEqual([
      'confidence threshold must be between 0 and 1',
    ]);
  });
});

describe('scaleText', () => {
  it('lists the grades best first, one per line', () => {
    expect(scaleText('binary')).toBe(
      '1 (Relevant): the result answers the query\n0 (Not relevant): the result does not answer the query'
    );
    expect(
      scaleText('esci')
        .split('\n')
        .map((l) => l[0])
    ).toEqual(['3', '2', '1', '0']);
  });
});

describe('validateJudgeSettings', () => {
  it('ignores the fields of a disabled judge', () => {
    expect(validateJudgeSettings({ ...DEFAULT_JUDGE_SETTINGS, model: '', prompt: '' })).toEqual([]);
  });
  it('defaults are valid', () => {
    expect(validateJudgeSettings(DEFAULT_JUDGE_SETTINGS)).toEqual([]);
  });
  it('catches missing placeholders, model and document settings', () => {
    const errors = validateJudgeSettings({
      ...DEFAULT_JUDGE_SETTINGS,
      enabled: true,
      model: ' ',
      prompt: 'rate {query}',
      provider: 'openai',
      base_url: 'localhost',
    });
    expect(errors).toEqual([
      'model is required',
      'base URL must be an http(s) URL',
      'prompt must contain {results}',
      'prompt must contain {scale}',
    ]);
  });
});

describe('ndcg', () => {
  it('1 when already sorted by relevance', () => {
    expect(ndcg([3, 2, 0])).toBe(1);
  });
  it('matches a hand-computed value', () => {
    // gains [0, 7]: dcg = 7/log2(3), ideal = 7/log2(2) = 7
    expect(ndcg([0, 3])).toBeCloseTo(1 / Math.log2(3), 10);
  });
  it('unjudged counts as 0; null when nothing relevant or no results', () => {
    expect(ndcg([null, 1])).toBeCloseTo(1 / Math.log2(3), 10);
    expect(ndcg([0, null])).toBeNull();
    expect(ndcg([])).toBeNull();
  });
  it('@k truncates both dcg and ideal', () => {
    expect(ndcg([0, 3], 1)).toBe(0);
    expect(ndcg([3, 0, 2], 1)).toBe(1);
  });
  it('mean skips nulls', () => {
    expect(mean([1, null, 0])).toBe(0.5);
    expect(mean([null])).toBeNull();
  });
});

describe('clickRank', () => {
  it('uses the position when there is one, else the place in the results', () => {
    expect(clickRank(4, 'b', ['a', 'b'])).toBe(4);
    expect(clickRank(undefined, 'b', ['a', 'b'])).toBe(2);
    expect(clickRank(undefined, 'z', ['a', 'b'])).toBeUndefined();
    expect(clickRank(undefined, undefined, ['a'])).toBeUndefined();
  });
});

describe('clickStats', () => {
  it('no clicks', () => {
    expect(clickStats([])).toEqual({
      clicks: 0,
      top_click_rank: null,
      lowest_click_rank: null,
      rr: 0,
    });
  });
  it('top and lowest click rank, RR', () => {
    expect(clickStats([7, 2, 2])).toEqual({
      clicks: 3,
      top_click_rank: 2,
      lowest_click_rank: 7,
      rr: 0.5,
    });
  });
  it('ignores invalid positions', () => {
    expect(clickStats([0, NaN, 4]).top_click_rank).toBe(4);
  });
  it('MRR counts searches without clicks as 0', () => {
    expect(meanReciprocalRank([clickStats([1]), clickStats([])])).toBe(0.5);
    expect(meanReciprocalRank([])).toBeNull();
  });
});

describe('judging', () => {
  it('maps every scale onto 0-3', () => {
    expect([toRelevance(1, 'binary'), toRelevance(0, 'binary')]).toEqual([3, 0]);
    expect([0, 1, 2].map((g) => toRelevance(g, 'wands'))).toEqual([0, 2, 3]);
    expect([0, 1, 2, 3].map((g) => toRelevance(g, 'esci'))).toEqual([0, 1, 2, 3]);
  });

  it('fills the prompt', () => {
    const p = judgePrompt(DEFAULT_JUDGE_SETTINGS, 'vitamin d', ['title: a', 'title: b']);
    expect(p).toContain('A shopper searched for: vitamin d');
    expect(p).toContain('[1] title: a\n[2] title: b');
    expect(p).toContain('3 (Exact)');
    expect(p).not.toMatch(/\{(query|results|scale)\}/);
  });

  it('accepts exactly one grade on the scale per result', () => {
    const ok = {
      grades: [
        { result: 2, grade: 0, reason: 'no' },
        { result: 1, grade: 3, reason: 'yes' },
      ],
    };
    expect(readGrades(ok, 2, 'esci')).toEqual([
      { grade: 3, reason: 'yes' },
      { grade: 0, reason: 'no' },
    ]);
    expect(() => readGrades(ok, 3, 'esci')).toThrow('no grade for result 3');
    expect(() => readGrades(ok, 2, 'wands')).toThrow('not on the wands scale');
    expect(() => readGrades({ grades: [ok.grades[0], ok.grades[0]] }, 2, 'esci')).toThrow('twice');
    expect(() => readGrades({ grades: [{ result: 9, grade: 1 }] }, 2, 'esci')).toThrow('unknown');
    expect(() => readGrades('nope', 2, 'esci')).toThrow('no grades');
  });

  it('keeps Jev grades only at or above the threshold', () => {
    const answers = {
      r1: { choice: '3', probabilities: { '3': 0.9, '2': 0.1 } },
      r2: { choice: '1', probabilities: { '1': 0.4, '0': 0.35, '2': 0.25 } },
    };
    expect(readJevAnswers(answers, 2, 'esci', 0.5)).toEqual([
      { grade: 3, confidence: 0.9 },
      { grade: null, confidence: 0.4 },
    ]);
    expect(readJevAnswers(answers, 2, 'esci', 0).map((g) => g.grade)).toEqual([3, 1]);
    expect(() => readJevAnswers(answers, 3, 'esci', 0)).toThrow('result 3');
  });
});

describe('validateIndices', () => {
  it('names the UBI indices after a lowercase prefix', () => {
    expect(validateIndices(DEFAULT_INDICES)).toEqual([]);
    expect(DEFAULT_INDICES).toMatchObject({
      queries: 'ubi_queries',
      events: 'ubi_events',
      judgments: 'ubi_judgments',
    });
    expect(ubiIndexNames('chorus')).toEqual({
      queries: 'chorus_queries',
      events: 'chorus_events',
      judgments: 'chorus_judgments',
      attribution: 'chorus_attribution',
    });
    expect(validateIndices({ ...DEFAULT_INDICES, prefix: 'UBI' })).toHaveLength(1);
    expect(validateIndices({ ...DEFAULT_INDICES, prefix: '' })).toHaveLength(1);
  });
  it('needs the documents index only while the judge is on', () => {
    expect(validateIndices(DEFAULT_INDICES, true)).toEqual([
      'documents index is required while the LLM judge is on',
    ]);
    expect(validateIndices({ ...DEFAULT_INDICES, docs_index: 'demo_products' }, true)).toEqual([]);
    expect(
      validateIndices({ ...DEFAULT_INDICES, docs_index: 'p', docs_fields: ' , ' }, true)
    ).toEqual(['at least one text field is required']);
  });
});

describe('query segments', () => {
  // ties at 50 and 20 searches: each frequency lands wholly in one segment
  const counts = [
    { freq: 50, queries: 2 },
    { freq: 20, queries: 3 },
    { freq: 5, queries: 4 },
    { freq: 1, queries: 30 },
  ];
  it('cuts at frequency values, ties staying together', () => {
    expect(segmentThresholds(counts, DEFAULT_SEGMENT_SETTINGS)).toEqual({
      t_head: 50,
      t_torso: 20,
    });
    const [head, torso, tail] = segmentSummaries(counts, DEFAULT_SEGMENT_SETTINGS);
    expect([head.queries, torso.queries, tail.queries]).toEqual([2, 3, 34]);
    expect(head.traffic_share).toBeCloseTo(100 / 210);
    expect(tail).toMatchObject({ freq_min: 1, freq_max: 5 });
  });
  it('rejects cuts out of order', () => {
    expect(validateSegmentSettings(DEFAULT_SEGMENT_SETTINGS)).toEqual([]);
    expect(validateSegmentSettings({ head: 60, torso: 40 })).toHaveLength(1);
    expect(validateSegmentSettings({ head: 0, torso: 50 })).toHaveLength(1);
  });
});

describe('LTR explanation', () => {
  const rescore = {
    window_size: 100,
    query: { rescore_query: { sltr: { model: 'm', params: { keywords: 'zinc' } } } },
  };

  it('finds the sltr rescore in the stored request, as a list or an object', () => {
    for (const r of [[rescore], rescore]) {
      expect(ltrRescoreOf(JSON.stringify({ query: {}, rescore: r }))).toEqual({
        model: 'm',
        params: { keywords: 'zinc' },
        rescore,
      });
    }
  });

  it('is null without an LTR model, or for a request that is not JSON', () => {
    expect(ltrRescoreOf(JSON.stringify({ query: { match_all: {} } }))).toBeNull();
    expect(
      ltrRescoreOf(JSON.stringify({ rescore: [{ query: { rescore_query: { match_all: {} } } }] }))
    ).toBeNull();
    expect(ltrRescoreOf('not json')).toBeNull();
  });

  it('splits a linear score into weight × value, unmatched features adding 0', () => {
    const f = linearContributions(
      { a: 2, b: 0.5 },
      [
        { name: 'a', value: 1.5 },
        { name: 'b', value: null },
      ],
      3
    );
    expect(f).toEqual([
      { name: 'a', value: 1.5, contribution: 3 },
      { name: 'b', value: null, contribution: 0 },
    ]);
  });

  it('refuses a split that does not add up to the score', () => {
    expect(() => linearContributions({ a: 2 }, [{ name: 'a', value: 1 }], 5)).toThrow(/add up/);
  });
});

describe('sourceValue', () => {
  it('reads literal keys, nested paths and dotted keys', () => {
    expect(sourceValue({ title: 'x' }, 'title')).toBe('x');
    expect(sourceValue({ product: { title: 'x' } }, 'product.title')).toBe('x');
    expect(sourceValue({ 'product.title': 'x' }, 'product.title')).toBe('x');
    expect(sourceValue({ 'a.b': { c: 1 } }, 'a.b.c')).toBe(1);
    expect(sourceValue({ product: { names: ['a', 'b'] } }, 'product.names')).toEqual(['a', 'b']);
    expect(sourceValue({ product: 'x' }, 'product.title')).toBeUndefined();
    expect(sourceValue({}, 'missing')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'product.toString')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'constructor')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'toString.name')).toBeUndefined();
    expect(sourceValue({ product: { toString: 'own' } }, 'product.toString')).toBe('own');
  });
});

describe('sessionJourney', () => {
  it('shows what an event was about: its user_query, else its message', () => {
    const at = '2019-01-01T00:00:01.000Z';
    const { timeline } = sessionJourney(
      [],
      [
        { action_name: 'search', timestamp: at, message: 'gol' },
        { action_name: 'search', timestamp: at, message: 'gol', user_query: 'gold' },
        { action_name: 'page_view', timestamp: at },
      ]
    );
    expect(timeline.map((t) => t.text)).toEqual(['gol', 'gold', undefined]);
  });

  const q = (id: string, ts: string, hits?: string[]) => ({
    query_id: id,
    timestamp: `2019-01-01T00:00:0${ts}.000Z`,
    user_query: id,
    query_response_hit_ids: hits,
  });
  const ev = (action: string, ts: string, object?: string, queryId?: string, proxy = false) => ({
    action_name: action,
    timestamp: `2019-01-01T00:00:0${ts}.000Z`,
    query_id: queryId,
    event_attributes: {
      ...(object ? { object: { object_id: object } } : {}),
      ...(proxy ? { timestamp_origin: 'query_timestamp_proxy' } : {}),
    },
  });
  const queries = [q('q1', '1', ['a', 'b', 'c']), q('q2', '3'), q('q3', '5', ['b', 'c', 'd'])];
  const events = [
    ev('search', '1', undefined, 'q1'), // mirror of q1: not repeated in the timeline
    ev('click', '1', 'b', 'q1', true),
    ev('product_view', '2', 'b'),
    ev('purchase', '6', 'c'),
    ev('purchase', '6', 'x'),
    ev('purchase', '5', 'd'),
  ];
  const j = sessionJourney(queries, events);

  it('counts what each search adds', () => {
    expect(j.searches.map((s) => [s.results, s.clicks, s.new_products, s.seen_before])).toEqual([
      [3, 1, 3, 0],
      [null, 0, null, null], // no result list stored: unknown, not zero
      [3, 0, 1, 2],
    ]);
    expect(j.searches[2].overlap_previous).toBe(0.5); // compared with q1: q2 has no list
    expect(j.distinct_returned).toBe(4);
  });

  it('finds the searches before each purchase, and leaves ties open', () => {
    const by = Object.fromEntries(j.purchases.map((p) => [p.object_id, p]));
    expect([by.c.first_returned, by.c.last_returned]).toEqual([1, 3]);
    expect(by.x.first_returned).toBeNull();
    expect(by.d.first_returned).toBeNull(); // q3 has the same millisecond
    expect(by.d.tied).toEqual([3]);
  });

  it('counts result slots whose id could not be read', () => {
    const s = sessionJourney(
      [{ query_id: 'q', timestamp: 't', query_response_hit_ids: ['a', null] }],
      []
    ).searches[0];
    expect([s.results, s.new_products]).toEqual([2, 1]);
  });

  it('builds one timeline without the mirrored search event', () => {
    expect(j.timeline.map((t) => t.action)).toEqual([
      'search',
      'click',
      'product_view',
      'search',
      'search',
      'purchase',
      'purchase',
      'purchase',
    ]);
    expect(j.timeline[1]).toMatchObject({ search: 1, proxy_time: true });
  });
});

describe('median', () => {
  it('takes the middle value, or the mean of the middle two', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('diversityReport', () => {
  // A B C, then D E F (all new), then A B C again (nothing new, no overlap with D E F)
  const back = [
    { size: 3, new: 3, jaccard_prev: null },
    { size: 3, new: 3, jaccard_prev: 0 },
    { size: 3, new: 0, jaccard_prev: 0 },
  ];
  // A B, then A B C: partial overlap
  const refine = [
    { size: 2, new: 2, jaccard_prev: null },
    { size: 3, new: 1, jaccard_prev: 2 / 3 },
  ];

  it('splits sessions by the event and scores later searches', () => {
    const r = diversityReport(
      [
        { id: 'b', steps: back, has: true },
        { id: 'r', steps: refine, has: false },
      ],
      'purchase'
    );
    expect(r.cohorts.map((c) => c.name)).toEqual([
      '2+ searches, purchase',
      '2+ searches, no purchase',
      'All with 2+ searches',
    ]);
    const [buy, , all] = r.cohorts;
    expect(buy).toMatchObject({ sessions: 1, median_distinct: 6, later_searches: 2 });
    expect(buy.repeat_ratio).toBeCloseTo(1 / 3);
    expect([buy.novelty, buy.all_new, buy.identical, buy.partial]).toEqual([0.5, 0.5, 0, 0]);
    expect(all).toMatchObject({ sessions: 2, later_searches: 3, partial: 1 / 3 });
    expect(r.positions.map((p) => [p.position, p.searches, p.examples])).toEqual([
      ['2', 2, ['r']],
      ['3', 1, ['b']],
    ]);
  });

  it('marks a difference as real only when resampled sessions keep it', () => {
    const same = { size: 4, new: 0, jaccard_prev: 1 }; // identical to the previous search
    const fresh = { size: 4, new: 4, jaccard_prev: 0 };
    const first = { size: 4, new: 4, jaccard_prev: null };
    const many = (n: number, has: boolean, steps: DiversityStep[], tag = '') =>
      Array.from({ length: n }, (_, i) => ({ id: `${tag}${has}${i}`, steps, has }));
    const identical = (sessions: Parameters<typeof diversityReport>[0]) =>
      diversityReport(sessions, 'purchase').differences.find((d) => d.metric === 'identical')!;
    // every buying session repeats its search, no other one does
    expect(
      identical([...many(30, true, [first, same]), ...many(30, false, [first, fresh])]).real
    ).toBe(true);
    // both sides repeat in half their sessions
    const half = (has: boolean) => [
      ...many(15, has, [first, same]),
      ...many(15, has, [first, fresh], 'f'),
    ];
    expect(identical([...half(true), ...half(false)]).real).toBe(false);
  });

  it('has only the overall cohort without an event', () => {
    expect(
      diversityReport([{ id: 'b', steps: back, has: false }], '').cohorts.map((c) => c.name)
    ).toEqual(['All with 2+ searches']);
  });
});

describe('discovery curve', () => {
  it('averages distinct products seen over the sessions that reached each search', () => {
    const long = [
      { size: 2, new: 2, jaccard_prev: null },
      { size: 2, new: 1, jaccard_prev: 0.5 },
      { size: 2, new: 2, jaccard_prev: 0 },
    ];
    const short = long.slice(0, 2);
    const sessions = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `l${i}`, steps: long, has: false })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, steps: short, has: false })),
    ];
    expect(
      diversityReport(sessions, '').curve.map((p) => [p.search, p.sessions, p.distinct])
    ).toEqual([
      [1, 20, 2],
      [2, 20, 3],
      [3, 10, 5],
    ]);
  });
});

describe('discoveryReport', () => {
  it('sorts each event by whether and where search first returned its product', () => {
    const r = discoveryReport([
      { before: 0, first: null, ms: null },
      { before: 2, first: null, ms: null },
      { before: 3, first: 1, ms: 60000 },
      { before: 6, first: 6, ms: 1000 },
    ]);
    expect([r.events, r.no_search_before, r.not_returned, r.returned]).toEqual([4, 1, 1, 2]);
    expect(r.first_search.find((b) => b.bucket === '5+')!.events).toBe(1);
    expect(r.searches_after.map((b) => b.events)).toEqual([1, 0, 1, 0]);
    expect(r.median_ms).toBe(30500);
  });
});

describe('journeys', () => {
  const j = (id: string, seq: Array<[string, number]>, extra: Partial<RawJourney> = {}) => ({
    id,
    start: 100,
    tied: false,
    proxy: false,
    seq,
    ex: {},
    ...extra,
  });
  const opts = {
    from: 0,
    mode: 'exact' as const,
    cohort: 'all' as const,
    conversion: 'purchase',
    min_searches: 0,
    top: 20,
  };

  it('ends a path at its first conversion event, or with end', () => {
    const seq: Array<[string, number]> = [
      ['search', 1],
      ['purchase', 1],
      ['search', 1],
      ['purchase', 1],
    ];
    expect(journeyPath(seq, 'exact', 'purchase')).toEqual(['search', 'purchase']);
    expect(journeyPath(seq, 'exact')).toEqual(['search', 'purchase', 'search', 'purchase', 'end']);
    expect(journeyPath([['search', 1]], 'exact', 'purchase')).toEqual(['search', 'end']);
  });

  it('gives the conversion rate of each pattern before the conversion or end', () => {
    const raw = [
      j('a', [
        ['search', 1],
        ['click', 1],
        ['purchase', 1],
      ]),
      j('b', [
        ['search', 1],
        ['click', 1],
      ]),
      j('c', [['search', 1]]),
    ];
    const r = journeyReport(raw, { ...opts, cohort: 'with' });
    expect(r.patterns).toEqual([
      { path: ['search', 'click'], sessions: 2, converted: 1, rate: 0.5 },
      { path: ['search'], sessions: 1, converted: 0, rate: 0 },
    ]);
    expect(r.conversion_rate).toBeCloseTo(1 / 3);
    expect(journeyReport(raw, { ...opts, conversion: '' }).patterns).toBeUndefined();
  });

  it('splits sessions by the chosen conversion event', () => {
    const raw = [
      j('a', [
        ['search', 1],
        ['add_to_cart', 1],
      ]),
      j('b', [['search', 1]]),
    ];
    const ids = (cohort: 'with' | 'without', conversion: string) =>
      journeyReport(raw, { ...opts, cohort, conversion }).paths.flatMap((p) => p.examples);
    expect(ids('with', 'add_to_cart')).toEqual(['a']);
    expect(ids('without', 'add_to_cart')).toEqual(['b']);
    expect(ids('with', '')).toEqual([]); // no conversion chosen: nobody converted
  });

  it('compresses runs with counts, keeps search boundaries, and drops counts when abstract', () => {
    const seq: Array<[string, number]> = [
      ['search', 1],
      ['search', 1],
      ['click', 2],
      ['search', 1],
      ['click', 1],
    ];
    expect(journeyPath(seq, 'exact')).toEqual([
      'search',
      'search',
      'click*2',
      'search',
      'click',
      'end',
    ]);
    expect(journeyPath(seq, 'compressed')).toEqual([
      'search*2',
      'click*2',
      'search',
      'click',
      'end',
    ]);
    expect(journeyPath(seq, 'abstract')).toEqual(['search', 'click', 'search', 'click', 'end']);
    expect(
      journeyPath(
        [
          ['search', 1],
          ['click', 3],
        ],
        'abstract'
      )
    ).toEqual(
      journeyPath(
        [
          ['search', 1],
          ['click', 1],
        ],
        'abstract'
      )
    );
  });

  it('counts each session once, and all paths sum to the eligible sessions', () => {
    const r = journeyReport(
      [
        j('a', [
          ['search', 1],
          ['click', 1],
          ['purchase', 1],
          ['purchase', 1],
        ]),
        j('b', [
          ['search', 1],
          ['click', 1],
          ['purchase', 1],
        ]),
        j('c', [
          ['search', 1],
          ['search', 1],
        ]),
        j('d', [['search', 1]], { start: -5 }), // started before the range
      ],
      opts
    );
    expect(r.eligible).toBe(3);
    expect(r.started_before).toBe(1);
    expect(r.paths.map((p) => [p.path.join('>'), p.sessions, p.examples])).toEqual([
      ['search>click>purchase', 2, ['a', 'b']],
      ['search>search>end', 1, ['c']],
    ]);
    expect(r.paths.reduce((a, p) => a + p.sessions, 0)).toBe(r.eligible);
  });

  it('filters by minimum searches, and flags tie-broken order', () => {
    const r = journeyReport(
      [
        j(
          'a',
          [
            ['search', 1],
            ['click', 1],
          ],
          { tied: true }
        ),
        j(
          'b',
          [
            ['search', 1],
            ['search', 1],
          ],
          { proxy: true }
        ),
        j('c', [['product_view', 1]]),
      ],
      { ...opts, min_searches: 1 }
    );
    expect([r.eligible, r.tied, r.proxy]).toEqual([2, 1, 1]);
    expect(r.paths.map((p) => p.examples)).toEqual([['a'], ['b']]);
  });
});

describe('attribution overview', () => {
  // the aggregations of dev/attribution-fixture.ndjson, model fixture-1 (hand-computed there)
  const aggs: AttributionAggs = {
    sessions: { value: 4 },
    converted: { value: 3 },
    credit: { value: 3 },
    earlier: { credit: { value: 0.5294 } },
    multi: { sessions: { value: 2 } },
    falls: { doc_count: 5 },
    classes: {
      buckets: [
        { key: 'first', doc_count: 4, credit: { value: 1.1765 }, last: { value: 1 } },
        { key: 'refinement', doc_count: 2, credit: { value: 0.8235 }, last: { value: 1 } },
        { key: 'new_direction', doc_count: 2, credit: { value: 1 }, last: { value: 1 } },
        { key: 'repeat', doc_count: 1, credit: { value: 0 }, last: { value: 0 } },
      ],
    },
  };
  const o = { index: 'x_attribution', model_version: 'fixture-1', model_versions: ['fixture-1'] };

  it('turns the aggregations into shares', () => {
    const r = attributionReport(aggs, o);
    if (r.status !== 'ok') throw new Error(r.status);
    expect(r).toMatchObject({
      sessions: 4,
      converted_sessions: 3,
      multi_search_conversions: 2,
      credit_total: 3,
      falls: 5,
      approximate: false,
    });
    expect(r.multi_search_share).toBeCloseTo(2 / 3);
    expect(r.earlier_credit_share).toBeCloseTo(0.5294 / 3);
    expect(r.classes.map((c) => c.class)).toEqual([
      'first',
      'new_direction',
      'refinement',
      'repeat',
    ]);
    expect(r.classes[0].credit_share).toBeCloseTo(1.1765 / 3);
    expect(r.classes[0].last_share).toBeCloseTo(1 / 3);
    expect(r.classes.reduce((s, c) => s + c.credit_share, 0)).toBeCloseTo(1);
  });

  it('has no shares without converted sessions, and says when counts are approximate', () => {
    const none = {
      ...aggs,
      sessions: { value: 50000 },
      converted: { value: 0 },
      credit: { value: 0 },
      classes: { buckets: [] },
    };
    const r = attributionReport(none, o);
    if (r.status !== 'ok') throw new Error(r.status);
    expect(r.multi_search_share).toBeNull();
    expect(r.earlier_credit_share).toBeNull();
    expect(r.approximate).toBe(true);
  });

  it('names the classes that learned credit favours over last search', () => {
    const r = attributionReport(aggs, o);
    if (r.status !== 'ok') throw new Error(r.status);
    const u = undervaluedClasses(r.classes)!;
    expect(u.classes).toEqual(['first']);
    expect(u.credit_share).toBeCloseTo(1.1765 / 3);
    expect(undervaluedClasses(r.classes.filter((c) => c.class === 'repeat'))).toBeNull();
  });
});

describe('sessionAttribution', () => {
  const doc = (qid: string, v: string, before: number, after: number, credit: number) =>
    ({
      query_id: qid,
      session_id: 's1',
      timestamp: '2026-12-01T10:00:00Z',
      p_before: before,
      p_after: after,
      delta: after - before,
      credit,
      last_search_credit: 0,
      converted: true,
      class: 'first',
      model_version: v,
      schema_version: 1,
    }) as AttributionDoc;
  const searches = [
    { n: 1, query_id: 'q1' },
    { n: 2, query_id: 'q2' },
  ];

  it('orders the points by search and keeps the model version with most documents', () => {
    const a = sessionAttribution(
      [
        doc('q2', 'm1', 0.25, 0.55, 0.67),
        doc('q1', 'm1', 0.1, 0.25, 0.33),
        doc('q1', 'm0', 0.1, 0.2, 1),
      ],
      searches
    )!;
    expect(a.model_version).toBe('m1');
    expect(a.model_versions).toEqual(['m1', 'm0']);
    expect(a.base).toBe(0.1);
    expect(a.points.map((p) => [p.n, p.p_after])).toEqual([
      [1, 0.25],
      [2, 0.55],
    ]);
  });

  it('is null without documents, or when none matches a search of the session', () => {
    expect(sessionAttribution([], searches)).toBeNull();
    expect(sessionAttribution([doc('qx', 'm1', 0.1, 0.2, 1)], searches)).toBeNull();
  });
});

describe('queryContribution', () => {
  const d = (qid: string, credit: number, last: number) => ({
    query_id: qid,
    credit,
    last_search_credit: last,
  });
  const text = new Map([
    ['a1', 'running shoes'],
    ['a2', 'running shoes'],
    ['b1', 'nike pegasus'],
  ]);

  it('sums credit per query text, largest difference either way first', () => {
    const r = queryContribution(
      [d('a1', 0.5, 0), d('a2', 0.3, 0), d('b1', 0.3, 1), d('zz', 1, 1)],
      text,
      {
        limit: 10,
        truncated: false,
      }
    );
    expect(r.rows.map((x) => [x.query, x.searches])).toEqual([
      ['running shoes', 2],
      ['nike pegasus', 1],
    ]);
    expect(r.rows[0].difference).toBeCloseTo(0.8);
    expect(r.rows[1].difference).toBeCloseTo(-0.7);
    expect(r).toMatchObject({
      queries: 2,
      searches: 4,
      unmatched: 1,
      single_text: false,
      undervalued: 0, // +0.8 is under one conversion
    });
    expect(
      queryContribution([d('a1', 1, 0), d('a2', 0.5, 0)], text, { limit: 10, truncated: false })
        .undervalued
    ).toBe(1);
  });

  it('says when every search has the same text, and keeps to the limit', () => {
    const same = new Map([
      ['a1', '[query text unavailable]'],
      ['a2', '[query text unavailable]'],
    ]);
    expect(
      queryContribution([d('a1', 1, 0), d('a2', 0, 1)], same, { limit: 10, truncated: false })
        .single_text
    ).toBe(true);
    expect(
      queryContribution([d('a1', 1, 0), d('b1', 0, 1)], text, { limit: 1, truncated: true }).rows
    ).toHaveLength(1);
  });
});
