# Tasks: Attribution tab UI

Work items for [the plan](0011-attribution-tab.md) and [ADR 0011](../adr/0011-learned-search-attribution.md).
Each task is one pull request unless it says otherwise. Every task that adds logic adds its test,
passes `./build.sh`, and gets a look on the dev cluster with the feature on, off, and on with no
attribution index.

## Done

- [x] Feature switch `attribution` (Settings → Features), off by default; stored settings without it
  fall back to off.
- [x] Preview tab on fictional data (`public/attribution.tsx`) with the five views of the concept.

## 1. Contract and settings

- [x] **T1.1 Index setting.** Add `attribution` to `Indices`, derived from the prefix like the queries
  and events indices (`<prefix>_attribution`, read-only under Settings → Indices; reach a versioned
  index through an alias), and the settings `PUT` schema. Test: settings stored before
  the change read back with the default.
- [x] **T1.2 Document type.** `AttributionDoc` in `common/index.ts` with the ADR's fields and
  `ATTRIBUTION_SCHEMA_VERSION = 1`.
- [x] **T1.3 Synthetic fixture.** A few hand-built sessions (converted and not, one with a negative
  delta, one with a single search) with hand-computed totals, used by every test below. Plus a
  dev script that loads it into a local index for manual checks.
- [x] **T1.4 Index checks.** Index missing, or a pattern or range with no searches → a status the
  tab explains; a
  `schema_version` other than 1 → refused with a message; list the `model_version` values present.

## 2. Overview (concept page 1)

- [x] **T2.1 Route.** `GET /attribution?from&to&model_version` (plan step 2): sessions, converted
  sessions, multi-search conversions, credit to earlier searches, and `sum(credit)` /
  `sum(last_search_credit)` per `class`. Pure `attributionReport()` in `common/` with tests.
- [x] **T2.2 Wire the overview.** Replace the fictional overview numbers and class bars with the
  route; date picker and model-version picker like the other tabs; loading and error states.
- [x] **T2.3 Insight callout.** Generate the "undervalued by last-search" sentence from the data
  (classes whose learned share exceeds their last-search share), or hide it when none do.
- [x] **T2.4 Approximation notes.** Say when session counts are approximate (cardinality above its
  precision threshold) and always name the model version and "not a causal estimate".

## 3. Query contribution (concept page 2)

- [x] **T3.1 Route.** `GET /attribution/queries`: page the credited searches (credit or last-search
  credit above 0) with `search_after`, capped at 50k and the cap reported; join `user_query` from
  the queries index in batches of 1000, collapsed on `query_id`; sum per query; the 500 largest
  differences either way go to the table.
- [x] **T3.2 Table.** Query, searches, last-search credit, learned credit, difference; sortable,
  paged; default sort by difference. Top row's callout generated from the data.
- [x] **T3.3 Links.** Each query opens the Searches tab filtered to it (`public/links.ts`).
- [x] **T3.4 No query text.** When every search has the same `user_query`, show the note from the
  ADR instead of a one-row table.
- [ ] **T3.5 Performance check.** (Open: the dev indices are too small to say anything; needs a
  scored full Coveo import.) Time the route on the largest dev index; if it is too slow, raise
  a schema-version-2 request to copy `user_query` into the document instead of caching here.

## 4. Session explorer (concept page 3)

- [x] **T4.1 Session route.** `GET /sessions/{id}` also returns the session's attribution, matched to
  its searches by `query_id` (a repeated id goes to its first search), for the model version with
  most documents in the session. Skipped while the tab is off; no index means no attribution.
- [x] **T4.2 Curve in the session panel.** Probability chart (start + one point per search) in
  `public/sessions.tsx`; nothing drawn when the session has no attribution docs.
- [x] **T4.3 Per-search rows.** Delta in pp (negative in the danger colour) and credit on each search
  of the session timeline.
- [x] **T4.4 Example in the tab.** Replace the fictional session in the Attribution tab with a link
  list of sessions to explore (largest credit to an earlier search, largest negative delta), each
  opening the session panel. One row per session (`GET /attribution/sessions`, collapsed on
  `session_id`), for the overview's range and model version.

## 5. Journey patterns (concept page 4)

- [x] **T5.1 Conversion rate per pattern.** Reuse the Journeys report (`/journeys`); add the
  conversion rate per path where it is missing, rather than a second path engine. A pattern is a path
  without its last token (the conversion or end), counted over every cohort.
- [x] **T5.2 Wire the section.** Replace the fictional patterns with the top paths by sessions and
  their conversion rate; link to the Journeys tab. Keep the "intent as well as search quality"
  note.

## 6. Actions and diagnostics (concept page 5)

- [x] **T6.1 Counters that the index supports.** Undervalued queries (learned credit at least one
  conversion above last-search credit) and searches that lowered the predicted chance (delta < 0).
  "High result overlap" is left out: it is not in the index. Each card scrolls to its list.
- [ ] **T6.2 Counters that need more data.** (Waiting on a decision; both cards stay fictional.) Categories with insufficient diversity and query
  clusters with missing discovery: decide whether they are derivable from existing indices; if
  not, drop them from the tab and record why.
- [ ] **T6.3 Model diagnostics panel.** (Waiting on a decision: it changes the contract.) Show what the producer records in the index `_meta`
  (PR-AUC, calibration, sample sizes, stability, baseline comparison). Needs those keys added to
  the ADR's contract first.
- [x] **T6.4 Evaluation table.** Keep as static text.

## 7. Finish

- [ ] **T7.1 Remove the fictional data** and the preview banner once sections 2–6 are wired; the
  switch label loses "(preview, fictional data)".
- [ ] **T7.2 README** (section written; screenshot still to add) section for the tab and the index contract, with a screenshot in
  `docs/images`.
- [ ] **T7.3 ADR 0011 status** → Accepted.

## Order and dependencies

T1.x first. Then 2, 3 and 4 in any order (4 does not need 2). 5 depends only on the Journeys
report. T6.1 needs 3; T6.3 needs the contract change. 7 last.
