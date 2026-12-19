# Plan: Attribution tab (ADR 0011)

The plugin reads the attribution index described in
[ADR 0011](../adr/0011-learned-search-attribution.md) and shows it. It never computes credit.
Each step is one pull request, shippable on its own.

## 0. Before starting

- A filled attribution index must exist on the dev cluster. Until the producer delivers one, step 1
  includes a small synthetic fixture (a few sessions, hand-computed totals) loaded by the tests.
- Nothing here blocks on the model's quality: the plugin shows whatever `model_version` is there.

## 1. Settings and types

- `common/index.ts`: add `attribution` to `Indices` / `DEFAULT_INDICES` (`ubi_attribution`) and
  `attribution: false` to `FeatureSettings` / `DEFAULT_FEATURE_SETTINGS`; add the
  `AttributionDoc` type with the ADR's fields and `ATTRIBUTION_SCHEMA_VERSION = 1`.
- `public/settings.tsx`: one more box under Features, one more field under Indices.
- `server/routes.ts`: the settings `PUT` schema accepts both.
- Stored settings written before this change have neither key: reading must fall back to the
  defaults (check `readSection` merges, add a test).

## 2. Overview route and tab

- `common/index.ts`: `attributionReport(rows)`, a pure function from aggregation buckets to the
  response, tested in `common/index.test.ts` against the fixture's hand-computed numbers.
- `server/routes.ts`: `GET /attribution?from&to&model_version`. One search on the attribution
  index, filtered by `timestamp` and `model_version`:
  - sessions and converted sessions (cardinality of `session_id`, overall and where `converted`);
  - multi-search conversions (converted sessions with 2+ searches);
  - credit to earlier searches (`sum(credit)` where `last_search_credit` is 0, over total credit);
  - per `class`: `sum(credit)` and `sum(last_search_credit)`;
  - the `model_version` values present, for the picker.
  Index missing → 404 with a message the tab shows. Unknown `schema_version` → refused.
- `public/attribution.tsx`: the four numbers, the by-class bars (last search against learned),
  the model-version picker, and the "not a causal estimate" note with the model version.
- `public/application.tsx`: the tab, shown when `features.attribution` is on.
- Cardinality is approximate above its precision threshold: say so in the UI the way the Sessions
  tab does for its caps.

## 3. Per-query table

- `GET /attribution/queries`. The attribution docs carry no query text, so the server pages them
  for the range (composite on `query_id`, capped at 50k searches, cap reported), reads `user_query`
  for those ids from the queries index in batches, and sums per query.
- If that is too slow, ask the producer to copy `user_query` into the document (schema version 2)
  rather than building a join cache here.
- Columns: query, searches, last-search credit, learned credit, difference. Sort by difference.
- Each row links to the search list filtered to that query (`public/links.ts`).
- When every query has the same text (a dataset without query text) the table has one row: show the note from
  the ADR instead.

## 4. Session panel

- `GET /sessions/{id}` additionally reads the session's attribution docs (one `terms` query on
  `session_id`, at most the panel's 5000 searches) and returns them keyed by `query_id`.
- `public/sessions.tsx`: the probability curve over the session's searches and, on each search in
  the timeline, its delta (negative in the danger colour) and credit. No docs → nothing is drawn.
- Reuse the chart component already used by `event_charts.tsx` / `diversity.tsx`.

## 5. Docs

- README: the tab, the index contract, a screenshot in `docs/images`.
- ADR 0011 status → Accepted when step 2 merges.

## Not in this plan

The concept's action counters, Quepid export, and a conversion-rate column in Journeys.

## Checks per step

`yarn test` for the touched files, `yarn lint`, and a manual look on the dev cluster with the
feature on, off, and on with a missing index.
