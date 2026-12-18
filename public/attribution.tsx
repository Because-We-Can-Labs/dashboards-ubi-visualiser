/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Criteria,
  EuiAccordion,
  EuiBadge,
  EuiBasicTable,
  EuiButtonEmpty,
  EuiCallOut,
  EuiFlexGrid,
  EuiFlexGroup,
  EuiFlexItem,
  EuiHorizontalRule,
  EuiLink,
  EuiPanel,
  EuiProgress,
  EuiSelect,
  EuiSpacer,
  EuiStat,
  EuiSuperDatePicker,
  EuiText,
  EuiTextColor,
  EuiTitle,
} from '@elastic/eui';
import { HttpStart } from '../../../src/core/public';
import {
  API_BASE,
  AttributionReport,
  AttributionSessionRow,
  AttributionSessions,
  AttributionExample,
  AttributionExamples,
  JourneyReport,
  UNDERVALUED_MIN,
  QueryContribution,
  QueryCreditRow,
  undervaluedClasses,
} from '../common';
import { httpErrorMessage } from './http_error';
import { ConversionWarning, tokenLabel } from './journeys';

// shortcut: the sections below the overview still show the concept's fictional numbers; each is
// wired to the attribution index in docs/plans/0011-attribution-tab-tasks.md (groups 3 to 6)
// shortcut: no data behind these two yet (task T6.2); they stay fictional until it is decided
const FICTIONAL_ACTIONS = [
  {
    n: 14,
    title: 'Product categories with insufficient diversity',
    text: 'Evaluate diversification strategies across consecutive searches.',
  },
  {
    n: 23,
    title: 'Query clusters with missing product discovery',
    text: 'Inspect why eventually purchased products did not appear in earlier relevant searches.',
  },
];

const EVALUATION = [
  ['nDCG@10', 'Contribution to successful discovery'],
  ['Click-through rate', 'Direct and assisted conversion credit'],
  ['Zero-result rate', 'Journey friction'],
  ['Result diversity', 'Cross-query product novelty'],
  ['Query relevance', 'Contribution to intent resolution'],
  ['Individual query', 'Complete shopping journey'],
].map(([traditional, journey]) => ({ traditional, journey }));

const pct = (v: number) => `${Math.round(v * 100)}%`;
const pctOne = (v: number) => `${(v * 100).toFixed(1)}%`;
const pp = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)} pp`;

const ATTRIBUTION_QUERIES_ID = 'ubiAttributionQueries';
const ATTRIBUTION_SESSIONS_ID = 'ubiAttributionSessions';

function Section({
  id,
  title,
  about,
  fictional,
  children,
}: {
  id?: string;
  title: string;
  about: string;
  fictional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div id={id}>
      <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
        <EuiFlexItem grow={false}>
          <EuiTitle size="s">
            <h2>{title}</h2>
          </EuiTitle>
        </EuiFlexItem>
        {fictional && (
          <EuiFlexItem grow={false}>
            <EuiBadge color="warning" iconType="beaker">
              Fictional data
            </EuiBadge>
          </EuiFlexItem>
        )}
      </EuiFlexGroup>
      <EuiText size="s" color="subdued">
        <p>{about}</p>
      </EuiText>
      <EuiSpacer size="m" />
      {children}
      <EuiHorizontalRule />
    </div>
  );
}

function Bar({
  label,
  value,
  max,
  color,
}: {
  label: string;
  value: number;
  max: number;
  color: string;
}) {
  return (
    <EuiProgress
      value={value}
      max={max}
      color={color}
      size="m"
      label={label}
      valueText={`${Math.round(value)}%`}
    />
  );
}

type Report = Extract<AttributionReport, { status: 'ok' }>;

const stat = (title: string, description: string) => (
  <EuiFlexItem>
    <EuiPanel hasBorder>
      <EuiStat title={title} description={description} titleSize="m" />
    </EuiPanel>
  </EuiFlexItem>
);

function Overview({ r }: { r: Report }) {
  const max = Math.max(50, ...r.classes.flatMap((c) => [c.credit_share * 100, c.last_share * 100]));
  const up = undervaluedClasses(r.classes);
  const share = (v: number | null) => (v === null ? '—' : pct(v));
  return (
    <>
      <EuiFlexGrid columns={4}>
        {stat(r.sessions.toLocaleString(), 'Search sessions')}
        {stat(r.converted_sessions.toLocaleString(), 'Converted sessions')}
        {stat(share(r.multi_search_share), 'Multi-search conversions')}
        {stat(share(r.earlier_credit_share), 'Credit to earlier searches')}
      </EuiFlexGrid>
      <EuiSpacer />
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>Conversion credit by search class</h3>
        </EuiTitle>
        <EuiSpacer size="m" />
        {r.classes.length === 0 && (
          <EuiText size="s" color="subdued">
            No converted sessions in this range.
          </EuiText>
        )}
        {r.classes.map((c) => (
          <EuiFlexGroup key={c.class} alignItems="center" responsive={false}>
            <EuiFlexItem grow={2}>
              <EuiText size="s">
                {c.class}
                <br />
                <EuiTextColor color="subdued">
                  <small>
                    {c.searches.toLocaleString()} {c.searches === 1 ? 'search' : 'searches'}
                  </small>
                </EuiTextColor>
              </EuiText>
            </EuiFlexItem>
            <EuiFlexItem grow={5}>
              <Bar label="Last search" value={c.last_share * 100} max={max} color="subdued" />
              <EuiSpacer size="xs" />
              <Bar label="ML attribution" value={c.credit_share * 100} max={max} color="success" />
              <EuiSpacer size="s" />
            </EuiFlexItem>
          </EuiFlexGroup>
        ))}
      </EuiPanel>
      {up && (
        <>
          <EuiSpacer />
          <EuiCallOut color="success" title="Undervalued by last-search attribution">
            <p>
              {up.classes.join(', ')} {up.classes.length > 1 ? 'receive' : 'receives'}{' '}
              {pct(up.credit_share)} of learned conversion credit, compared with{' '}
              {pct(up.last_share)} under last-search attribution.
            </p>
          </EuiCallOut>
        </>
      )}
      <EuiSpacer size="s" />
      <EuiText size="xs" color="subdued">
        <p>
          Model <strong>{r.model_version}</strong>. One credit per converted session, shared among
          its searches by how much each raised the predicted chance of a conversion. Model-derived
          credit is not a causal estimate. Searches are counted by their own time, so a session
          crossing the range&apos;s edge contributes only part of its credit
          {Math.abs(r.credit_total - r.converted_sessions) > 0.01 &&
            ` (here ${r.credit_total.toFixed(1)} credit for ${r.converted_sessions} converted sessions)`}
          .{r.approximate && ' Session counts above 40,000 are approximate.'}
        </p>
      </EuiText>
    </>
  );
}

const NOT_OK: Record<
  Exclude<AttributionReport['status'], 'ok'>,
  (r: AttributionReport) => string
> = {
  missing: (r) =>
    `No attribution index ${r.index}. It is filled by an offline attribution model; point an alias with this name at its index.`,
  empty: (r) => `${r.index} has no searches in this time range.`,
  unsupported: (r) =>
    `${r.index} uses schema version ${
      r.status === 'unsupported' ? r.schema_versions.join(', ') : ''
    }; this version of the plugin reads version 1 only.`,
};

/** The overview, read from the attribution index. */
interface Scope {
  from: string;
  to: string;
  model_version: string;
}

interface Range {
  start: string;
  end: string;
}

function OverviewSection({
  http,
  range,
  setRange,
  onScope,
}: {
  http: HttpStart;
  range: Range;
  setRange: (r: Range) => void;
  onScope: (s: Scope | null, r: Report | null) => void; // what the overview shows, for below
}) {
  const [version, setVersion] = useState('');
  const [data, setData] = useState<AttributionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latest = useRef(0); // only the newest request may set the report
  const load = useCallback(() => {
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    http
      .get<AttributionReport>(`${API_BASE}/attribution`, {
        query: { from: range.start, to: range.end, model_version: version },
      })
      .then((r) => {
        if (call !== latest.current) return;
        setData(r);
        onScope(
          r.status === 'ok'
            ? { from: range.start, to: range.end, model_version: r.model_version }
            : null,
          r.status === 'ok' ? r : null
        );
      })
      .catch((e) => call === latest.current && setError(httpErrorMessage(e)))
      .finally(() => call === latest.current && setLoading(false));
  }, [http, range, version, onScope]);
  useEffect(load, [load]);

  return (
    <Section
      title="Search attribution"
      about="Which search interactions contribute to successful product discovery, and which deserve investigation?"
    >
      <EuiFlexGroup wrap gutterSize="s">
        {data?.status === 'ok' && data.model_versions.length > 1 && (
          <EuiFlexItem grow={false} style={{ minWidth: 200 }}>
            <EuiSelect
              aria-label="Model version"
              prepend="Model"
              compressed
              value={data.model_version}
              options={data.model_versions.map((v) => ({ value: v, text: v }))}
              onChange={(e) => setVersion(e.target.value)}
            />
          </EuiFlexItem>
        )}
        <EuiFlexItem>
          <EuiSuperDatePicker
            compressed
            start={range.start}
            end={range.end}
            onTimeChange={({ start, end }) => setRange({ start, end })}
            onRefresh={load}
            isLoading={loading}
          />
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiSpacer size="m" />
      {error && <EuiCallOut color="danger" title={error} />}
      {data && data.status !== 'ok' && (
        <EuiCallOut color="primary" iconType="iInCircle" title={NOT_OK[data.status](data)} />
      )}
      {data?.status === 'ok' && <Overview r={data} />}
    </Section>
  );
}

const fmtCredit = (v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 1 });

/** Credit per query text: last-search against learned, largest differences first. */
/** Converted sessions where one query helped without being the last search. */
function QueryExamples({
  http,
  scope,
  query,
  onOpenSession,
  onClose,
}: {
  http: HttpStart;
  scope: Scope;
  query: string;
  onOpenSession: (id: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<AttributionExamples | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
    let live = true;
    http
      .get<AttributionExamples>(`${API_BASE}/attribution/examples`, {
        query: { ...scope, query },
      })
      .then((r) => live && setData(r))
      .catch((e) => live && setError(httpErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [http, scope, query]);
  return (
    <EuiPanel hasBorder>
      <EuiFlexGroup justifyContent="spaceBetween" responsive={false} alignItems="center">
        <EuiFlexItem grow={false}>
          <EuiTitle size="xs">
            <h3>Sessions where “{query || '(empty)'}” helped without being the last search</h3>
          </EuiTitle>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiButtonEmpty size="s" iconType="cross" onClick={onClose}>
            Close
          </EuiButtonEmpty>
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiText size="s" color="subdued">
        <p>
          {data
            ? `${data.sessions.toLocaleString()} converted sessions credited it while their last search was something else; the ${data.rows.length} where it got the most are shown. Open one to see its whole journey.`
            : 'Loading…'}
          {data?.truncated &&
            ' This query has many searches: only the first 10,000 were looked at, so the count is low.'}
        </p>
      </EuiText>
      {error && <EuiCallOut color="danger" title={error} />}
      {data && (
        <EuiBasicTable<AttributionExample>
          tableCaption={`Example sessions for ${query}`}
          items={data.rows}
          noItemsMessage="None in this range: the query was never credited without being the last search."
          columns={[
            {
              name: 'Journey: each search (change in predicted chance, credit), then the conversion',
              render: (r: AttributionExample) => (
                <span>
                  {r.steps.map((st, k) => (
                    <span key={k}>
                      {k > 0 && ' → '}
                      {st.query === query ? (
                        <strong>{st.query}</strong>
                      ) : (
                        (st.query ?? <i>unknown</i>)
                      )}{' '}
                      <EuiTextColor
                        color={
                          Math.round(st.delta * 100) === 0
                            ? 'subdued'
                            : st.delta < 0
                              ? 'danger'
                              : 'success'
                        }
                      >
                        ({pp(st.delta)}, {Math.round(st.credit * 100)}%)
                      </EuiTextColor>
                    </span>
                  ))}
                  {' → '}
                  <EuiBadge color="hollow">conversion</EuiBadge>
                </span>
              ),
            },
            {
              field: 'session_id',
              name: 'Session',
              width: '110px',
              render: (id: string) => (
                // eslint-disable-next-line @elastic/eui/require-href-for-link -- opens the panel
                <EuiLink onClick={() => onOpenSession(id)} title={id}>
                  Open
                </EuiLink>
              ),
            },
          ]}
        />
      )}
    </EuiPanel>
  );
}

function QueryContributionSection({
  http,
  scope,
  onOpenQuery,
  onOpenSession,
  onLoaded,
}: {
  http: HttpStart;
  scope: Scope | null;
  onOpenQuery: (text: string) => void;
  onOpenSession: (id: string) => void;
  onLoaded: (q: QueryContribution | null) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [data, setData] = useState<QueryContribution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [table, setTable] = useState<{
    index: number;
    size: number;
    field: keyof QueryCreditRow;
    direction: 'asc' | 'desc';
  }>({ index: 0, size: 10, field: 'difference', direction: 'desc' });
  useEffect(() => {
    setData(null);
    setError(null);
    setPicked(null);
    if (!scope) return;
    let live = true;
    http
      .get<QueryContribution>(`${API_BASE}/attribution/queries`, { query: { ...scope } })
      .then((r) => {
        if (!live) return;
        setData(r);
        onLoaded(r);
      })
      .catch((e) => live && setError(httpErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [http, scope, onLoaded]);

  const sorted = [...(data?.rows ?? [])].sort((a, b) => {
    const x = a[table.field];
    const y = b[table.field];
    const c = typeof x === 'number' ? x - (y as number) : String(x).localeCompare(String(y));
    return table.direction === 'asc' ? c : -c;
  });
  const top = data?.rows
    .filter((x) => x.difference > 0)
    .sort((a, b) => b.difference - a.difference)[0];
  return (
    <Section
      id={ATTRIBUTION_QUERIES_ID}
      title="Discover undervalued queries"
      about="Queries whose searches the model credits more than last-search attribution does: they help journeys that end in a conversion without being the search just before it."
    >
      {error && <EuiCallOut color="danger" title={error} />}
      {!scope && (
        <EuiText size="s" color="subdued">
          Needs attribution data (see the overview).
        </EuiText>
      )}
      {data?.single_text && (
        <EuiCallOut
          color="primary"
          iconType="iInCircle"
          title="Every credited search has the same query text, so there is no per-query view."
        >
          <p>
            This happens with datasets published without query text. Use the credit by search class
            above instead.
          </p>
        </EuiCallOut>
      )}
      {data && !data.single_text && (
        <>
          <EuiPanel hasBorder>
            <EuiBasicTable<QueryCreditRow>
              tableCaption="Queries ranked by the difference between learned and last-search credit"
              items={sorted.slice(table.index * table.size, (table.index + 1) * table.size)}
              noItemsMessage="No credited searches in this range."
              pagination={{
                pageIndex: table.index,
                pageSize: table.size,
                totalItemCount: sorted.length,
                pageSizeOptions: [10, 25, 50],
              }}
              sorting={{ sort: { field: table.field, direction: table.direction } }}
              onChange={({ page, sort }: Criteria<QueryCreditRow>) =>
                setTable((t) => ({
                  index: page?.index ?? t.index,
                  size: page?.size ?? t.size,
                  field: (sort?.field as keyof QueryCreditRow) ?? t.field,
                  direction: sort?.direction ?? t.direction,
                }))
              }
              columns={[
                {
                  field: 'query',
                  name: 'Query',
                  sortable: true,
                  render: (q: string) => (
                    // eslint-disable-next-line @elastic/eui/require-href-for-link -- switches tab and filter
                    <EuiLink onClick={() => onOpenQuery(q)} title="Show its searches">
                      {q || <i>(empty)</i>}
                    </EuiLink>
                  ),
                },
                { field: 'searches', name: 'Credited searches', sortable: true, align: 'right' },
                {
                  field: 'last',
                  name: 'Last search',
                  sortable: true,
                  align: 'right',
                  render: fmtCredit,
                },
                {
                  field: 'learned',
                  name: 'ML credit',
                  sortable: true,
                  align: 'right',
                  render: fmtCredit,
                },
                {
                  field: 'difference',
                  name: 'Difference',
                  sortable: true,
                  align: 'right',
                  render: (v: number) => (
                    <EuiText size="s" color={v > 0 ? 'success' : 'subdued'}>
                      <strong>{(v > 0 ? '+' : '') + fmtCredit(v)}</strong>
                    </EuiText>
                  ),
                },
                {
                  name: 'Examples',
                  align: 'right',
                  render: (r: QueryCreditRow) =>
                    r.learned > r.last ? (
                      // eslint-disable-next-line @elastic/eui/require-href-for-link -- shows a list below
                      <EuiLink onClick={() => setPicked(r.query)}>Show sessions</EuiLink>
                    ) : null,
                },
              ]}
            />
            <EuiText size="xs" color="subdued">
              <p>
                Credit in converted sessions: 1 per session, so a column adds up to the converted
                sessions. {data.queries.toLocaleString()} queries with credit
                {data.rows.length < data.queries &&
                  `, the ${data.rows.length} largest differences shown`}
                .
                {data.truncated &&
                  ` Only the first ${data.searches.toLocaleString()} credited searches were read: narrow the time range for all of them.`}
                {data.unmatched > 0 &&
                  ` ${data.unmatched.toLocaleString()} credited searches have no matching query in the queries index and are left out.`}
              </p>
            </EuiText>
          </EuiPanel>
          {picked !== null && scope && (
            <>
              <EuiSpacer />
              <QueryExamples
                http={http}
                scope={scope}
                query={picked}
                onOpenSession={onOpenSession}
                onClose={() => setPicked(null)}
              />
            </>
          )}
          {top && (
            <>
              <EuiSpacer />
              <EuiCallOut
                color="success"
                title={`Most undervalued query: ${top.query || '(empty)'}`}
              >
                <p>
                  The model credits it with {fmtCredit(top.learned)} conversions, against{' '}
                  {fmtCredit(top.last)} when only the last search before a conversion counts.
                </p>
              </EuiCallOut>
            </>
          )}
        </>
      )}
      <EuiSpacer />
      <EuiText size="s">
        <h4>How a search engineer uses this</h4>
        <ul>
          <li>
            <strong>Prioritize relevance evaluation:</strong> add high-assisted-credit queries to a
            Quepid case.
          </li>
          <li>
            <strong>Investigate result sets:</strong> compare the products found by early and late
            searches.
          </li>
          <li>
            <strong>Validate improvements:</strong> use relevance judgments and controlled
            experiments to test changes.
          </li>
        </ul>
      </EuiText>
    </Section>
  );
}

/** Sessions worth opening: where the model credits an earlier search, and where it drops. */
function SessionsToExplore({
  http,
  scope,
  onOpenSession,
}: {
  http: HttpStart;
  scope: Scope | null;
  onOpenSession: (id: string) => void;
}) {
  const [data, setData] = useState<AttributionSessions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
    if (!scope) return;
    let live = true;
    http
      .get<AttributionSessions>(`${API_BASE}/attribution/sessions`, { query: { ...scope } })
      .then((r) => live && setData(r))
      .catch((e) => live && setError(httpErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [http, scope]);

  const list = (
    title: string,
    rows: AttributionSessionRow[],
    value: (r: AttributionSessionRow) => string
  ) => (
    <EuiFlexItem>
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>{title}</h3>
        </EuiTitle>
        <EuiSpacer size="s" />
        <EuiBasicTable<AttributionSessionRow>
          tableCaption={title}
          items={rows}
          noItemsMessage="None in this range."
          columns={[
            {
              name: 'Session',
              render: (r: AttributionSessionRow) => (
                // eslint-disable-next-line @elastic/eui/require-href-for-link -- opens the session panel
                <EuiLink onClick={() => onOpenSession(r.session_id)}>{r.session_id}</EuiLink>
              ),
            },
            { name: 'Value', align: 'right', render: value },
          ]}
        />
      </EuiPanel>
    </EuiFlexItem>
  );

  return (
    <Section
      id={ATTRIBUTION_SESSIONS_ID}
      title="Explain a shopping journey"
      about="Sessions where the model's predicted chance of a conversion moved the most. Open one to see its curve and each search's credit."
    >
      {error && <EuiCallOut color="danger" title={error} />}
      {!scope && (
        <EuiText size="s" color="subdued">
          Needs attribution data (see the overview).
        </EuiText>
      )}
      {data && (
        <EuiFlexGroup>
          {list(
            'Most credit to a search before the last',
            data.assisted,
            (r) => `${Math.round(r.credit * 100)}% credit`
          )}
          {list(
            'Largest drops in predicted chance',
            data.friction,
            (r) => `${Math.round(r.delta * 100)} pp`
          )}
        </EuiFlexGroup>
      )}
    </Section>
  );
}

const PATTERN_ROWS = 5;

/** Conversion rate by journey pattern, from the Journeys report with the configured conversion event. */
function JourneyPatterns({
  http,
  range,
  conversion,
  onOpenJourneys,
}: {
  http: HttpStart;
  range: Range;
  conversion: string;
  onOpenJourneys: () => void;
}) {
  const [data, setData] = useState<JourneyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
    let live = true;
    http
      .get<JourneyReport>(`${API_BASE}/journeys`, {
        query: {
          from: range.start,
          to: range.end,
          preset: 'search',
          mode: 'compressed',
          conversion,
          min_searches: 1,
          top: PATTERN_ROWS,
        },
      })
      .then((r) => live && setData(r))
      .catch((e) => live && setError(httpErrorMessage(e)));
    return () => {
      live = false;
    };
  }, [http, range, conversion]);

  const overall = data?.conversion_rate ?? 0;
  const max = Math.max(overall, ...(data?.patterns ?? []).map((p) => p.rate), 0.01);
  return (
    <Section
      title="Productive or unproductive?"
      about={`Common ways shoppers searched and clicked, and how often each way ended in ${conversion}.`}
    >
      {error && <EuiCallOut color="danger" title={error} />}
      {data?.conversion_check && <ConversionWarning event={conversion} c={data.conversion_check} />}
      {/* rates only mean something when some conversions belong to a session */}
      {data?.conversion_check && data.conversion_check.no_session < data.conversion_check.total && (
        <EuiPanel hasBorder>
          <EuiTitle size="xs">
            <h3>Observed conversion rate by journey pattern</h3>
          </EuiTitle>
          <EuiText size="s">
            <p>
              On average, <strong>{pctOne(overall)}</strong> of the {data.eligible.toLocaleString()}{' '}
              sessions with a search ended in <strong>{conversion}</strong>.
            </p>
          </EuiText>
          <EuiAccordion id="journeyPatternsHelp" buttonContent="How to read this">
            <EuiText size="s">
              <ul>
                <li>
                  Each row is a group of sessions that did the same thing before ending in{' '}
                  {conversion} or leaving, counting only searches and clicks. Search → Click means
                  one search, then a click on a result; product views and cart actions are left out.
                </li>
                <li>
                  The percentage is how many sessions in the group then ended in {conversion}, and
                  the line under the bar gives the counts.
                </li>
                <li>
                  Bar length is scaled: the longest possible bar is the highest rate shown (
                  {pctOne(max)}), not 100%. Compare bars with each other and with the dark line.
                </li>
                <li>
                  The dark line on each bar is the average, {pctOne(overall)}. Green bars are above
                  it, red bars below it; the text next to the rate says the same.
                </li>
                <li>
                  A difference can come from what shoppers wanted as well as from search quality:
                  someone who clicks three results may simply be more ready to buy.
                </li>
              </ul>
            </EuiText>
          </EuiAccordion>
          <EuiSpacer size="m" />
          {(data.patterns ?? []).map((p) => {
            const above = p.rate >= overall;
            const ratio = overall > 0 ? p.rate / overall : 0;
            return (
              <div key={p.path.join('>')}>
                <EuiFlexGroup justifyContent="spaceBetween" responsive={false} gutterSize="s">
                  <EuiFlexItem grow={false}>
                    <EuiText size="s">
                      <strong>{p.path.map(tokenLabel).join(' → ')}</strong>
                    </EuiText>
                  </EuiFlexItem>
                  <EuiFlexItem grow={false}>
                    <EuiText size="s">
                      <strong>{pctOne(p.rate)}</strong> ended in {conversion} ·{' '}
                      <EuiTextColor color={above ? 'success' : 'danger'}>
                        {above
                          ? `${ratio.toFixed(1)}× the average`
                          : `below the average (${pctOne(overall)})`}
                      </EuiTextColor>
                    </EuiText>
                  </EuiFlexItem>
                </EuiFlexGroup>
                <div style={{ position: 'relative' }}>
                  <EuiProgress
                    value={p.rate}
                    max={max}
                    size="m"
                    color={above ? 'success' : 'danger'}
                  />
                  <div
                    title={`Average: ${pctOne(overall)}`}
                    style={{
                      position: 'absolute',
                      left: `${(overall / max) * 100}%`,
                      top: -3,
                      bottom: -3,
                      width: 2,
                      background: 'currentColor', // the text colour, so it follows the theme
                    }}
                  />
                </div>
                <EuiText size="xs" color="subdued">
                  {p.converted.toLocaleString()} of {p.sessions.toLocaleString()} sessions
                </EuiText>
                <EuiSpacer size="m" />
              </div>
            );
          })}
          <EuiText size="xs" color="subdued">
            {/* eslint-disable-next-line @elastic/eui/require-href-for-link -- switches tab */}
            <EuiLink onClick={onOpenJourneys}>More paths in the Journeys tab</EuiLink>
          </EuiText>
        </EuiPanel>
      )}
      <EuiSpacer />
      <EuiText size="s">
        <h4>Questions to investigate</h4>
        <ul>
          <li>Does query reformulation help users discover relevant products?</li>
          <li>Do repeated result sets create friction?</li>
          <li>Is result diversity associated with successful exploration?</li>
          <li>
            Do multiple searches represent productive exploration or unsuccessful attempts to find
            something?
          </li>
        </ul>
      </EuiText>
    </Section>
  );
}

const goTo = (id: string) =>
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

function Improvement({
  report,
  queries,
}: {
  report: Report | null;
  queries: QueryContribution | null;
}) {
  const card = (
    key: string,
    n: number | string,
    title: string,
    text: string,
    o: { target?: string; fictional?: boolean } = {}
  ) => (
    <EuiFlexItem key={key}>
      <EuiPanel hasBorder>
        <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
          <EuiFlexItem grow={false}>
            <EuiStat title={n} description={title} titleSize="m" titleColor="success" />
          </EuiFlexItem>
          {o.fictional && (
            <EuiFlexItem grow={false}>
              <EuiBadge color="warning" iconType="beaker">
                Fictional data
              </EuiBadge>
            </EuiFlexItem>
          )}
        </EuiFlexGroup>
        <EuiText size="s" color="subdued">
          {text}{' '}
          {o.target && (
            // eslint-disable-next-line @elastic/eui/require-href-for-link -- scrolls to the list
            <EuiLink onClick={() => goTo(o.target!)}>Show them</EuiLink>
          )}
        </EuiText>
      </EuiPanel>
    </EuiFlexItem>
  );
  return (
    <Section
      title="Turn insights into action"
      about="Attribution should help prioritize search experiments, not just produce another conversion report."
    >
      <EuiFlexGrid columns={2}>
        {card(
          'undervalued',
          queries && !queries.single_text ? queries.undervalued.toLocaleString() : '—',
          'Undervalued discovery queries',
          `Credited with at least ${UNDERVALUED_MIN} conversion more by the model than by last-search attribution: candidates for a Quepid relevance case.`,
          { target: ATTRIBUTION_QUERIES_ID }
        )}
        {card(
          'falls',
          report ? report.falls.toLocaleString() : '—',
          'Searches that lowered the predicted chance',
          'Possible friction: look at their results against the search before.',
          { target: ATTRIBUTION_SESSIONS_ID }
        )}
        {FICTIONAL_ACTIONS.map((a) => card(a.title, a.n, a.title, a.text, { fictional: true }))}
      </EuiFlexGrid>
      <EuiSpacer />
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>From attribution to search evaluation</h3>
        </EuiTitle>
        <EuiBasicTable
          tableCaption="Traditional and journey-aware search evaluation"
          items={EVALUATION}
          columns={[
            { field: 'traditional', name: 'Traditional search evaluation' },
            { field: 'journey', name: 'Journey-aware evaluation' },
          ]}
        />
      </EuiPanel>
      <EuiSpacer />
      <EuiCallOut color="primary" title="Model diagnostics are essential">
        <p>
          Display prediction quality, calibration, sample sizes and attribution stability. Compare
          against simple baselines and validate interventions with controlled experiments.
        </p>
      </EuiCallOut>
    </Section>
  );
}

/** The Attribution tab (ADR 0011): partly read from the attribution index, partly a preview. */
export function AttributionView({
  http,
  defaultRange,
  conversion,
  onOpenSession,
  onOpenQuery,
  onOpenJourneys,
}: {
  http: HttpStart;
  defaultRange: string;
  conversion: string;
  onOpenSession: (id: string) => void;
  onOpenQuery: (text: string) => void;
  onOpenJourneys: () => void;
}) {
  const [scope, setScope] = useState<Scope | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [queries, setQueries] = useState<QueryContribution | null>(null);
  const onScope = useCallback((s: Scope | null, r: Report | null) => {
    setScope(s);
    setReport(r);
    if (!s) setQueries(null);
  }, []);
  const [range, setRange] = useState<Range>({ start: defaultRange, end: 'now' });
  useEffect(() => setRange({ start: defaultRange, end: 'now' }), [defaultRange]);
  return (
    <>
      <EuiCallOut color="warning" iconType="beaker" size="s" title="Partly a preview">
        <p>
          The parts marked Fictional data still show made-up numbers, to show the planned views. The
          rest reads the attribution index and your UBI data.
        </p>
      </EuiCallOut>
      <EuiSpacer />
      <OverviewSection http={http} range={range} setRange={setRange} onScope={onScope} />
      <QueryContributionSection
        http={http}
        scope={scope}
        onOpenQuery={onOpenQuery}
        onOpenSession={onOpenSession}
        onLoaded={setQueries}
      />
      <SessionsToExplore http={http} scope={scope} onOpenSession={onOpenSession} />
      <JourneyPatterns
        http={http}
        range={range}
        conversion={conversion}
        onOpenJourneys={onOpenJourneys}
      />
      <Improvement report={report} queries={queries} />
    </>
  );
}
