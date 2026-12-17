#!/usr/bin/env bash
# Copyright dashboards-ubi-visualiser contributors
# SPDX-License-Identifier: Apache-2.0
#
# Load the synthetic attribution fixture into <prefix>_attribution for a manual look at the
# Attribution tab: ./dev/load-attribution-fixture.sh http://127.0.0.1:9201 coveo-pilot
#
# Hand-computed totals for model fixture-1 (the default, most documents), searches on 2026-12-01:
#   sessions 4, converted 3 (s1, s2, s4), multi-search conversions 2 (s1, s4), 5 falls,
#   credit to earlier searches 0.5294 of 3 = 17.6%,
#   learned share by class: first 39.2%, new_direction 33.3%, refinement 27.5%, repeat 0%;
#   last-search share: first, new_direction, refinement 33.3% each, repeat 0%.
# fixture-0 has one converted single-search session (s5).
set -euo pipefail
URL=${1:?OpenSearch URL}
INDEX="${2:?UBI data prefix}_attribution"
HERE=$(cd "$(dirname "$0")" && pwd)
code=$(curl -s -o /dev/null -w '%{http_code}' "$URL/$INDEX")
if [ "$code" = 200 ]; then echo "$INDEX exists; delete it yourself first if it is a fixture" >&2; exit 1; fi
# the mapping the producer must use (ADR 0011): keywords, so the tab can aggregate on them
curl -sf -X PUT "$URL/$INDEX" -H 'Content-Type: application/json' -d '{
  "mappings": { "dynamic": "strict", "properties": {
    "query_id": {"type": "keyword"}, "session_id": {"type": "keyword"}, "timestamp": {"type": "date"},
    "p_before": {"type": "float"}, "p_after": {"type": "float"}, "delta": {"type": "float"},
    "credit": {"type": "float"}, "last_search_credit": {"type": "float"},
    "converted": {"type": "boolean"}, "class": {"type": "keyword"},
    "model_version": {"type": "keyword"}, "schema_version": {"type": "integer"} } } }' >/dev/null
curl -sf -X POST "$URL/$INDEX/_bulk?refresh=true" -H 'Content-Type: application/x-ndjson' \
  --data-binary "@$HERE/attribution-fixture.ndjson" | grep -q '"errors":false'
echo "loaded $(grep -c '"index"' "$HERE/attribution-fixture.ndjson") documents into $INDEX"
