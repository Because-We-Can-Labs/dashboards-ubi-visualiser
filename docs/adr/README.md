# Architecture decision records

- [1. Record architecture decisions](0001-record-architecture-decisions.md)
- [2. Store query–document judgements in one index, one document per pair and source](0002-store-judgments-in-one-index.md)
- [3. Store settings and API keys in an OpenSearch index](0003-store-settings-and-api-keys-in-opensearch.md)
- [4. LLM judge: three providers, strict answers](0004-llm-judge-providers-and-structured-output.md)
- [5. Grading scales and the 0–3 relevance mapping](0005-grading-scales-and-relevance-mapping.md)
- [6. Run the judge in batches of 10, from the search list's filters](0006-judge-in-small-billed-batches.md)
- [7. Query segments by share of searches](0007-query-segments-by-traffic-share.md)
- [8. Configurable index names, including the documents index](0008-configurable-index-names.md)
- [9. One nDCG metric with a configurable cutoff](0009-single-ndcg-with-configurable-cutoff.md)
- [10. A sessions view next to the search list](0010-sessions-view.md)
- [11. Show learned search attribution read from an index](0011-learned-search-attribution.md)
