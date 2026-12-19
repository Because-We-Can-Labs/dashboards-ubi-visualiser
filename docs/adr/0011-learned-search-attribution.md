# 11. Show learned search attribution read from an index

Date: 2026-12-17
Status: Proposed

## Context

Last-search attribution gives the whole purchase to the search just before it, so early discovery
searches look useless when judged alone. A learned alternative scores every search of a session
with the chance of a later purchase, and credits a search with how much it raised that chance.

Such a model needs training and batch scoring, which don't belong in a Dashboards plugin.

## Decision

The plugin does not build, train or run an attribution model. It reads an **attribution index**
that an offline process outside this repository fills, and shows what is in it. How the numbers are
produced is that process's business.

The index is the whole contract. Its name follows the UBI data prefix like the queries and events
indices: `<prefix>_attribution`, so `ubi_attribution` by default. A producer that writes versioned
indices points an alias with that name at them, the way the Coveo pilot's `coveo-pilot_queries`
alias reaches its queries index. One document per search, mapped exactly like this
(`dynamic: strict`; `dev/load-attribution-fixture.sh` creates it):

| Field | Type | Meaning |
| --- | --- | --- |
| `query_id` | keyword | the search, as in the queries index |
| `session_id` | keyword | its session |
| `timestamp` | date | the search's timestamp |
| `p_before`, `p_after` | float | predicted chance of a later purchase before and after the search |
| `delta` | float | `p_after - p_before`; negative values are shown as friction |
| `credit` | float | share of the session's conversion given to this search; adds up to 1 per converted session, 0 elsewhere |
| `last_search_credit` | float | 1 for the last search before the conversion, else 0 |
| `converted` | boolean | the session has a conversion after this search |
| `class` | keyword | the producer's grouping of searches, shown as given |
| `model_version` | keyword | which model or baseline produced the document |
| `schema_version` | integer | 1 |

A conversion is an event with the `action_name` set in Settings → General → Conversion event
(default `purchase`). The index does not record it: the producer must score for the same event,
and the plugin uses the setting only where it reads events itself (the journey patterns).

The plugin adds, in this order:

1. An **Attribution** tab: sessions, converted sessions, multi-search conversions, credit to
   earlier searches, and last-search against learned credit by `class` and by query.
2. In the session panel, the probability curve and each search's delta and credit.

The tab is an optional feature like Diversity and Journeys (Settings → Features), off by default.
When it is on and the index is missing, it says so; it refuses a `schema_version` it does not know.
With several `model_version` values in the index, it shows one at a time, by default the one with
the most searches in the time range. The document `_id` is the producer's choice and never read;
one index may hold several model versions, so it must include the version.

What the overview counts, over the searches in the time range of one model version:

- **Search sessions**: distinct `session_id`.
- **Converted sessions**: the sum of `last_search_credit`, one per converted session.
- **Multi-search conversions**: distinct sessions with a search that has `converted: true` and
  `last_search_credit: 0`, i.e. two or more searches before the purchase.
- **Credit to earlier searches**: credit of searches with `last_search_credit: 0`, over all credit.
- **By class**: each class's share of all credit, against its share of all last-search credit.

Searches are filtered by their own `timestamp`, so a session that crosses the range's edge
contributes only part of its credit; the tab says so. Distinct counts are exact up to 40,000
sessions and approximate above, which the tab also says.

## Not doing now

Request-time scoring, training from the UI, the concept's action counters and Quepid export. The
Journeys tab already covers journey patterns.

## Consequences

- Credit is a statement about a model's predictions, not a causal estimate. The UI says so and
  names the `model_version`.
- The plugin gains no Python or ML dependency, and nothing here depends on how the index is filled:
  anyone can fill it with their own model or a simple heuristic.
- Without the index the plugin works as before.
- The per-query table groups by `user_query` joined from the queries index. Where every search has
  the same placeholder text (a dataset published without query text) only the by-class view is
  meaningful.
