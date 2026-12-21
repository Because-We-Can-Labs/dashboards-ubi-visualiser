# UBI Visualiser

An OpenSearch Dashboards plugin for search relevance work on top of
[User Behavior Insights](https://github.com/opensearch-project/user-behavior-insights) (UBI).
It does three things:

1. **[Search log](#1-search-log)**: every search your users ran, what they saw and what they did with it.
2. **[Judgements and metrics](#2-judgements-and-metrics)**: grade results yourself or with an LLM judge, and score each search with nDCG.
3. **[LTR effect with explanations](#3-ltr-effect-with-explanations)**: for searches reranked by a Learning to Rank model, see each result's model score and which features moved it.

[▶ Demo video (1:23)](docs/images/demo.mp4)

## 1. Search log

One row per search from `ubi_queries`, joined with its `ubi_events`:

- results, clicks, top and lowest click rank, reciprocal rank, and MRR for the page
- filters by time range, query prefix, query segment (head / torso / tail, by share of traffic)
  and event (searches whose own events, by `query_id`, include an action such as `click`)
- a detail panel per search: the results in the order shown, their relevance, clicks, carts
  and purchases, every event, and the query sent to OpenSearch

![Search log](docs/images/search-log.png)

### Sessions

The **Sessions** tab groups searches and events by UBI's `session_id`, newest first. Filter by the
number of searches and by an event anywhere in the session (for example "Has purchase"). A
session's panel shows its totals (searches, distinct products returned, purchases, and purchases
an earlier search had returned) and one timeline of its searches and events, each search linked
to its own panel.

Searches are counted from the queries index, so installations that log no `search` event still
get them. `session_id` is optional in UBI: without it this tab stays empty. See
[ADR 10](docs/adr/0010-sessions-view.md).

### Diversity

The **Diversity** tab describes how the results of successive searches in a session relate, for
sessions with 2+ searches, split by whether the session has an event (for example purchase):
distinct products returned, repeat ratio, and for each later search its novelty (share of products
no earlier search in the session returned) and overlap with the search before it, also by the
search's position in the session. A product counts as seen when a search returned it. The
per-session work runs in OpenSearch as a scripted metric, in batches of 1000 sessions.

### Attribution

The **Attribution** tab (off by default, Settings → Features) compares learned conversion credit
with last-search attribution. It reads `<prefix>_attribution`, one document per search with the
model's predicted chance of a purchase before and after it and the search's share of its session's
conversion. An offline model fills that index; the plugin only reads it. The mapping is in
`dev/load-attribution-fixture.sh`, and [ADR 11](docs/adr/0011-learned-search-attribution.md) is the
contract. Point an alias with that name at a versioned index.

- **Overview**: search sessions, converted sessions, multi-search conversions, credit to earlier
  searches and credit by search class, for one model version.
- **Undervalued queries**: learned against last-search credit per query, each opening its searches.
- **Sessions to explore**, and in every session's panel the predicted chance after each search with
  each search's change and credit.
- **Journey patterns**: conversion rate by the path before a purchase, from the Journeys report.
- **Actions**: undervalued queries and searches that lowered the predicted chance. Two more cards
  and the evaluation table are still a preview with fictional numbers, marked as such.

Credit is a statement about a model's predictions, not a causal estimate.
`dev/load-attribution-fixture.sh <opensearch-url> <prefix>` loads a small synthetic index with
hand-computed totals, for a look without a model.

## 2. Judgements and metrics

Each search gets nDCG@k (k defaults to 10, set in Settings → General) against the judgements in
`ubi_judgments` (`user_query`, `object_id`, `relevance` 0–3). Without that index the nDCG
columns stay blank. Judgements come from two sources:

- **Your own.** Any judgements you write to `ubi_judgments`, for example from human raters.
- **LLM judge.** "Judge unjudged results" (on when the judge is enabled in Settings → LLM-as-judge)
  grades the (query, result) pairs that have no judgement yet, for the searches matching the
  list's filters: "Judge 10", or "Judge all" in batches of 10 with Cancel. The judge reads each
  result's text from the documents index set in Settings → Indices; results not found there are
  skipped and counted.

Judge providers: Anthropic (official SDK, structured output), OpenAI or a compatible API such as
Ollama (`/chat/completions` with a strict JSON schema), and TypeSafe Jev (`/v1/systemone`, one
choice question per result; grades below the confidence threshold stay unjudged). An answer
that is not exactly one valid grade per result is discarded.

LLM judgements go to `ubi_judgments` with `source: llm`, the grade on its own scale, the scale,
the model and the reason. nDCG maps every scale onto 0–3, and your own judgement for the same
result wins over the LLM's.

## 3. LTR effect with explanations

Needs the [opensearch-ltr](https://github.com/opensearch-project/opensearch-learning-to-rank-base)
plugin; without it this part stays hidden. Settings → LTR lists the stored models with their
feature sets.

When a search was reranked by an LTR model (an `sltr` rescore in the stored query), its detail
panel names the model and adds a **Model score** column and one column per feature:

- **Linear models**: each feature's weight × value, so the columns add up to the score.
- **XGBoost** (`model/xgboost+json+raw`): SHAP values by TreeSHAP; the score is the model's
  average plus every feature's contribution.
- **Other models**: each feature's value, since the score can't be split.

Each contribution is drawn as a bar sized against the result's largest one, red when it pushed
the result down. The scores are recomputed now from the stored request against the documents
index set in Settings → Indices, so they can differ from the original ones if the documents changed.

![Detail panel of a search reranked by an XGBoost model, with SHAP values per feature](docs/images/ltr-explanation.png)

![Settings → LTR: stored models and their feature sets](docs/images/ltr-settings.png)

## Install

Every release on the releases page carries one zip per Dashboards version. Install it straight
from the release URL:

```sh
bin/opensearch-dashboards-plugin install \
  https://github.com/Because-We-Can-Labs/dashboards-ubi-visualiser/releases/download/v<version>/ubiVisualiser-<version>-osd-<dashboards-version>.zip
```

or download it and use `file:///path/to/ubiVisualiser-<version>-osd-<dashboards-version>.zip`. The file name is only a label:
the installer reads the versions from the manifest inside the zip.

A plugin only loads on the exact Dashboards version it was built for.

## Settings and API keys

Settings live in the `ubi_visualiser_settings` index: one document each for `general`,
`features`, `indices`, `segments`, `judge` and `api_keys`. Features: which of the Diversity,
Journeys and Attribution tabs are shown (Searches and Sessions always are). General includes the
conversion event, the `action_name` that counts as a conversion (default `purchase`; for example
`apply` or `download` outside e-commerce); the Attribution tab's journey patterns use it.

Upgrading from UBI Search Log (before 1.3): settings were kept in `ubi_search_log_settings`. Any
section not yet saved in the new index is read from there, so nothing is lost. Once you have
saved the settings and each API key again, delete the old index: it holds the keys unencrypted.

- Indices: the UBI data prefix, which names the UBI indices `<prefix>_queries`, `<prefix>_events`,
  the judgements index `<prefix>_judgments` and the attribution index `<prefix>_attribution` (default `ubi`: the UBI plugin's own names; use an
  alias for indices named otherwise), and the documents index the judge reads result text from,
  with its id field and text fields.
- Query segments: head / torso / tail. Queries are ranked by how often they were
  searched; head covers the first 33% of all searches, torso the next 34%, tail the rest, and queries
  searched equally often share a segment. The tab previews the split for the list's time range.

A judge API key is entered in Settings → LLM-as-judge and stored per provider
(`PUT`/`DELETE /api/ubi_visualiser/api_keys/{provider}`). It is write-only: no response ever
contains it, only whether one is stored. It is **not encrypted**, so restrict read access to that
index. A provider without a stored key falls back to the `UBI_JUDGE_API_KEY` environment variable
of Dashboards.

## Build

The plugin builds inside an OpenSearch Dashboards source checkout of the target version:

```sh
git clone --depth 1 --branch 3.10.0 https://github.com/opensearch-project/OpenSearch-Dashboards ~/work/osd/OpenSearch-Dashboards-3.10.0
cd ~/work/osd/OpenSearch-Dashboards-3.10.0 && nvm install && yarn osd bootstrap
./build.sh        # tests, type-check, lint (0 warnings), build/ubiVisualiser-<version>-osd-3.10.0.zip
```

`OSD_VERSION` and `OSD_DIR` override the version and checkout path.

## CI

`.github/workflows/build.yml` builds on every push and pull request and uploads the zip as an
artefact. Pushing a semver tag (`v1.2.3` or `1.2.3`) stamps that version into the plugin, creates the
GitHub release and attaches the zips; a tag with a `-` suffix (`v1.3.0-rc.1`) becomes a prerelease. To support another
Dashboards version, add it to the workflow's `osd_version` matrix.

## API

`/api/ubi_visualiser/searches`, `/api/ubi_visualiser/searches/{id}` and `/api/ubi_visualiser/settings`;
request and response fields are snake_case, as OpenSearch Dashboards conventions ask.

## Decisions

Why things are the way they are: [docs/adr](docs/adr/README.md).

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
