/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EuiBadge,
  EuiBasicTable,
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
  undervaluedClasses,
} from '../common';
import { httpErrorMessage } from './http_error';

// shortcut: the sections below the overview still show the concept's fictional numbers; each is
// wired to the attribution index in docs/plans/0011-attribution-tab-tasks.md (groups 3 to 6)
interface QueryRow {
  query: string;
  last: number;
  learned: number;
}
const QUERIES: QueryRow[] = [
  { query: 'running shoes', last: 12, learned: 87 },
  { query: 'waterproof shoes', last: 8, learned: 54 },
  { query: 'trail running shoes', last: 25, learned: 49 },
  { query: 'Nike Pegasus', last: 81, learned: 40 },
  { query: 'Nike Pegasus GTX', last: 65, learned: 32 },
];

const PATTERNS = [
  { name: 'Broad search → Refinement → Click', rate: 12.4, sessions: 2500 },
  { name: 'Search → Click → Search → Click', rate: 8.7, sessions: 3000 },
  { name: 'Single search → Click', rate: 5.2, sessions: 6000 },
  {
    name: 'Repeated searches with overlapping results',
    rate: 1.6,
    sessions: 4000,
  },
  { name: 'Multiple searches without clicks', rate: 0.4, sessions: 2000 },
];

const ACTIONS = [
  {
    n: 87,
    title: 'Undervalued discovery queries',
    text: 'Add high-assisted-credit queries to a Quepid relevance evaluation dataset.',
  },
  {
    n: 32,
    title: 'Unproductive query transitions',
    text: 'Investigate high result overlap and negative predicted conversion changes.',
  },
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
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

function Section({
  title,
  about,
  fictional,
  children,
}: {
  title: string;
  about: string;
  fictional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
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
    </>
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
          its searches by how much each raised the predicted chance of a purchase. Model-derived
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

function OverviewSection({
  http,
  defaultRange,
  onScope,
}: {
  http: HttpStart;
  defaultRange: string;
  onScope: (s: Scope | null) => void; // what the overview shows, for the sections below it
}) {
  const [range, setRange] = useState({ start: defaultRange, end: 'now' });
  const [version, setVersion] = useState('');
  const [data, setData] = useState<AttributionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setRange({ start: defaultRange, end: 'now' }), [defaultRange]);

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
            : null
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

function QueryContribution() {
  const rows = [...QUERIES].sort((a, b) => b.learned - b.last - (a.learned - a.last));
  return (
    <Section
      title="Discover undervalued queries"
      fictional
      about="Searches that look unsuccessful on their own but matter in the model's predictions of successful journeys."
    >
      <EuiPanel hasBorder>
        <EuiBasicTable<QueryRow>
          tableCaption="Queries ranked by learned conversion credit"
          items={rows}
          columns={[
            { field: 'query', name: 'Query' },
            { field: 'last', name: 'Last search', align: 'right' },
            { field: 'learned', name: 'ML credit', align: 'right' },
            {
              name: 'Difference',
              align: 'right',
              render: (r: QueryRow) => (
                <EuiText size="s" color={r.learned > r.last ? 'success' : 'subdued'}>
                  <strong>{signed(r.learned - r.last)}</strong>
                </EuiText>
              ),
            },
          ]}
        />
      </EuiPanel>
      <EuiSpacer />
      <EuiCallOut color="success" title={`Undervalued discovery query: ${rows[0].query}`}>
        <p>
          This query often appears early in successful journeys, even though it rarely immediately
          precedes a purchase.
        </p>
      </EuiCallOut>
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
      title="Explain a shopping journey"
      about="Sessions where the model's predicted chance of a purchase moved the most. Open one to see its curve and each search's credit."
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

function JourneyPatterns() {
  return (
    <Section
      title="Productive or unproductive?"
      fictional
      about="Journey sequences, result diversity and observed conversion rates, to spot possible search friction."
    >
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>Observed conversion rate by journey pattern</h3>
        </EuiTitle>
        <EuiSpacer size="m" />
        {PATTERNS.map((p) => (
          <div key={p.name}>
            <EuiProgress
              value={p.rate}
              max={15}
              size="m"
              color={p.rate >= 8 ? 'success' : p.rate >= 5 ? 'subdued' : 'danger'}
              label={p.name}
              valueText={`${p.rate}%`}
            />
            <EuiText size="xs" color="subdued">
              {p.sessions.toLocaleString()} sessions
            </EuiText>
            <EuiSpacer size="m" />
          </div>
        ))}
        <EuiText size="xs" color="subdued">
          Differences can reflect customer intent as well as search quality.
        </EuiText>
      </EuiPanel>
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

function Improvement() {
  return (
    <Section
      title="Turn insights into action"
      fictional
      about="Attribution should help prioritize search experiments, not just produce another conversion report."
    >
      <EuiFlexGrid columns={2}>
        {ACTIONS.map((a) => (
          <EuiFlexItem key={a.title}>
            <EuiPanel hasBorder>
              <EuiStat title={a.n} description={a.title} titleSize="m" titleColor="success" />
              <EuiText size="s" color="subdued">
                {a.text}
              </EuiText>
            </EuiPanel>
          </EuiFlexItem>
        ))}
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
  onOpenSession,
}: {
  http: HttpStart;
  defaultRange: string;
  onOpenSession: (id: string) => void;
}) {
  const [scope, setScope] = useState<Scope | null>(null);
  return (
    <>
      <EuiCallOut color="warning" iconType="beaker" size="s" title="Partly a preview">
        <p>
          The sections marked Fictional data still show made-up numbers, to show the planned views.
          The others read the attribution index.
        </p>
      </EuiCallOut>
      <EuiSpacer />
      <OverviewSection http={http} defaultRange={defaultRange} onScope={setScope} />
      <QueryContribution />
      <SessionsToExplore http={http} scope={scope} onOpenSession={onOpenSession} />
      <JourneyPatterns />
      <Improvement />
    </>
  );
}
