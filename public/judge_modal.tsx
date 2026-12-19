/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import {
  EuiBasicTable,
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiLoadingSpinner,
  EuiModal,
  EuiModalBody,
  EuiModalFooter,
  EuiModalHeader,
  EuiModalHeaderTitle,
  EuiProgress,
  EuiSpacer,
  EuiText,
  EuiTextColor,
} from '@elastic/eui';
import { HttpStart } from '../../../src/core/public';
import { API_BASE, JudgedItem, JudgeRunResult, SearchFilters, UnjudgedCount } from '../common';
import { httpErrorMessage } from './http_error';

const BATCH = 10; // pairs per request; "all" loops over batches so no request runs long

interface Totals {
  judged: number;
  uncertain: number;
  failed: number;
  errors: string[];
}

export function JudgeModal({
  http,
  filters,
  pageIds = [],
  onClose,
}: {
  http: HttpStart;
  filters: SearchFilters;
  pageIds?: string[]; // query_ids of the list page on screen: offers Judge this page
  onClose: (judgedAny: boolean) => void;
}) {
  const [count, setCount] = useState<UnjudgedCount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [goal, setGoal] = useState(0);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [items, setItems] = useState<JudgedItem[]>([]); // newest batch first
  const [remaining, setRemaining] = useState<number | null>(null);
  const [pageLeft, setPageLeft] = useState<number | null>(null);
  const [scope, setScope] = useState<'all' | 'page'>('all');
  const [pressed, setPressed] = useState(''); // the button whose run is going: it alone spins
  const cancelled = useRef(false);

  const { q, client, segment, event, from, to, id = '' } = filters;
  useEffect(() => {
    http
      .get<UnjudgedCount>(`${API_BASE}/judge/unjudged`, {
        query: { q, client, segment, event, from, to, id },
      })
      .then(setCount)
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, q, client, segment, event, from, to, id]);

  const pageId = pageIds.join(',');
  const pageFilters = { ...filters, id: pageId };
  useEffect(() => {
    if (!pageId) return;
    http
      .get<UnjudgedCount>(`${API_BASE}/judge/unjudged`, {
        query: { q, client, segment, event, from, to, id: pageId },
      })
      .then((c) => setPageLeft(c.pairs))
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, q, client, segment, event, from, to, pageId]);

  const run = async (limit: number, on: 'all' | 'page' = 'all') => {
    cancelled.current = false;
    setScope(on);
    setRunning(true);
    setGoal(limit);
    const t: Totals = { judged: 0, uncertain: 0, failed: 0, errors: [] };
    setTotals({ ...t });
    setItems([]);
    try {
      let left = limit;
      while (left > 0 && !cancelled.current) {
        const r = await http.post<JudgeRunResult>(`${API_BASE}/judge`, {
          body: JSON.stringify({
            filters: on === 'page' ? pageFilters : filters,
            limit: Math.min(BATCH, left),
          }),
        });
        t.judged += r.judged;
        t.uncertain += r.uncertain;
        t.failed += r.failed;
        t.errors = [...t.errors, ...r.errors].slice(0, 5);
        setTotals({ ...t });
        setItems((old) => [...(r.items ?? []), ...old]);
        const done = r.judged + r.uncertain;
        if (on === 'page') {
          setPageLeft(r.remaining);
          // the page's pairs are among all of them
          setRemaining((all) => Math.max(0, (all ?? count?.pairs ?? 0) - done));
        } else setRemaining(r.remaining);
        // failed pairs stay unjudged and lead the next batch: stop rather than pay for them again
        if (r.failed > 0 || done === 0 || r.remaining === 0) break;
        left -= done;
      }
    } catch (e) {
      setError(httpErrorMessage(e));
    } finally {
      setRunning(false);
    }
  };

  const progress = totals ? totals.judged + totals.uncertain + totals.failed : 0;
  const pairs = remaining ?? count?.pairs ?? 0;
  return (
    <EuiModal
      onClose={() => !running && onClose(Boolean(totals?.judged || totals?.uncertain))}
      style={{ width: items.length ? 960 : 560 }}
      aria-labelledby="ubiVisualiserJudgeTitle"
    >
      <EuiModalHeader>
        <EuiModalHeaderTitle id="ubiVisualiserJudgeTitle">
          Judge unjudged results
        </EuiModalHeaderTitle>
      </EuiModalHeader>
      <EuiModalBody>
        {error && <EuiCallOut color="danger" title={error} size="s" />}
        {!count && !error && (
          <EuiText size="s" color="subdued">
            <p>
              <EuiLoadingSpinner size="m" /> Counting the results that need a judgement: their
              searches, existing judgements and documents. On a wide time range this can take a
              while.
            </p>
          </EuiText>
        )}
        {count && (
          <EuiText size="s">
            <p>
              <strong>{count.pairs}</strong> results have no judgement yet
              {id
                ? ' in this search.'
                : `, in ${count.queries} queries of the ${count.searches} searches that match the list's current filters (query, user, segment, event, time range). A result counts once per query.`}
            </p>
            {count.no_document > 0 && (
              <p>
                {count.no_document} more are skipped: their id is not in the documents index set in
                Settings.
              </p>
            )}
            <p>
              The judge is called once per query and every call is billed by its provider. Your own
              judgement, where there is one, still wins over the judge&apos;s grade.
            </p>
            <p>
              <strong>Judge all</strong> judges all {count.pairs} results, so on a wide time range
              the LLM cost can be large. Check the count above first, or narrow the filters. Keep
              this page open: judging stops if you leave it, and what is already judged is kept.
            </p>
          </EuiText>
        )}
        {totals && (
          <>
            <EuiSpacer size="m" />
            <EuiProgress value={progress} max={Math.max(goal, progress, 1)} size="m" />
            <EuiSpacer size="s" />
            <EuiText size="s">
              <p>
                Judged {totals.judged}
                {totals.uncertain > 0 && `, ${totals.uncertain} below the confidence threshold`}
                {totals.failed > 0 && `, ${totals.failed} failed`}.{' '}
                {scope === 'page'
                  ? `${pageLeft ?? 0} still unjudged on this page.`
                  : `${pairs} still unjudged.`}
              </p>
              {totals.errors.map((e) => (
                <p key={e}>
                  <EuiTextColor color="danger" component="span">
                    {e}
                  </EuiTextColor>
                </p>
              ))}
            </EuiText>
          </>
        )}
        {items.length > 0 && (
          <>
            <EuiSpacer size="m" />
            <div style={{ maxHeight: 420, overflowY: 'auto' }}>
              <EuiBasicTable
                tableCaption="Judged results, newest first"
                items={items}
                columns={[
                  { field: 'query', name: 'Query', width: '20%' },
                  { field: 'document', name: 'Document', width: '40%' },
                  {
                    name: 'Judgement',
                    render: (r: JudgedItem) => (
                      <span title={r.reason}>
                        <strong>{r.label}</strong>
                        {r.grade != null && ` (${r.grade})`}
                        {r.reason && (
                          <EuiTextColor color="subdued" component="span">
                            {' '}
                            — {r.reason}
                          </EuiTextColor>
                        )}
                      </span>
                    ),
                  },
                ]}
              />
            </div>
          </>
        )}
      </EuiModalBody>
      <EuiModalFooter>
        {running ? (
          <EuiButtonEmpty onClick={() => (cancelled.current = true)}>
            Cancel after this batch
          </EuiButtonEmpty>
        ) : (
          <EuiButtonEmpty onClick={() => onClose(Boolean(totals?.judged || totals?.uncertain))}>
            Close
          </EuiButtonEmpty>
        )}
        <EuiButton
          isDisabled={running || !pairs}
          isLoading={running && pressed === '10'}
          onClick={() => {
            setPressed('10');
            run(10);
          }}
        >
          Judge 10
        </EuiButton>
        {pageId && (
          <EuiButton
            isDisabled={running || !pageLeft}
            isLoading={running && pressed === 'page'}
            onClick={() => {
              setPressed('page');
              run(pageLeft ?? 0, 'page');
            }}
          >
            Judge this page {pageLeft ?? ''}
          </EuiButton>
        )}
        <EuiButton
          fill
          isDisabled={running || !pairs}
          isLoading={running && pressed === 'all'}
          onClick={() => {
            setPressed('all');
            run(pairs);
          }}
        >
          Judge all {pairs || ''}
        </EuiButton>
      </EuiModalFooter>
    </EuiModal>
  );
}
