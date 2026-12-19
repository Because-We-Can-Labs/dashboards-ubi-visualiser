/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { SVGProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  Criteria,
  EuiBadge,
  EuiBasicTable,
  EuiBasicTableColumn,
  EuiButton,
  EuiButtonIcon,
  EuiCallOut,
  EuiCodeBlock,
  EuiDescriptionList,
  EuiFieldSearch,
  EuiFlexGroup,
  EuiFlexItem,
  EuiFlyout,
  EuiFlyoutBody,
  EuiFlyoutHeader,
  EuiHealth,
  EuiIcon,
  EuiLink,
  EuiPage,
  EuiPageBody,
  EuiSelect,
  EuiSpacer,
  EuiStat,
  EuiSuperDatePicker,
  EuiTab,
  EuiTabs,
  EuiText,
  EuiTextColor,
  EuiTitle,
  EuiToolTip,
} from '@elastic/eui';
import {
  AppMountParameters,
  ChromeStart,
  CoreStart,
  HttpStart,
  NotificationsStart,
  ScopedHistory,
} from '../../../src/core/public';
import { SettingsModal } from './settings';
import {
  API_BASE,
  clickRank,
  DEFAULT_FEATURE_SETTINGS,
  DEFAULT_GENERAL_SETTINGS,
  GeneralSettings,
  JUDGE_SCALES,
  JudgmentInfo,
  PAGE_SIZES,
  PLUGIN_NAME,
  SearchDetailResponse,
  SearchListResponse,
  SearchRow,
  Segment,
  SEGMENTS,
  SettingsResponse,
  UbiEvent,
} from '../common';
import { httpErrorMessage } from './http_error';
import { JudgeModal } from './judge_modal';
import { LtrNote, ltrColumns, useLtr } from './ltr_explanation';
import { appLink, searchUrl } from './links';
import { ActionBadges } from './badges';
import { SessionsView } from './sessions';
import { DiversityView } from './diversity';
import { JourneysView } from './journeys';
import { AttributionView } from './attribution';

/** OUI has no robot icon: a small one for the judge button. */
const RobotIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 16 16" width={16} height={16} fill="currentColor" aria-hidden="true" {...props}>
    <path d="M7.5 1h1v2h3A1.5 1.5 0 0 1 13 4.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3h3V1zm-3 3a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h7a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5h-7zM6 6.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2zm4 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2zM6 10h4v1H6v-1zM1 6h1.5v4H1V6zm12.5 0H15v4h-1.5V6z" />
  </svg>
);

const fmtTime = (ts: string) => new Date(ts).toLocaleString();

type HealthColor = 'success' | 'primary' | 'warning' | 'danger';

/**
 * Quality levels for metrics in [0, 1] such as RR and nDCG. Near 1 the most useful
 * result was at or very near the top; below 0.5 it typically sat lower than rank 2.
 */
const LEVELS: Array<{ min: number; color: HealthColor; name: string }> = [
  { min: 0.9, color: 'success', name: 'Very good' },
  { min: 0.7, color: 'primary', name: 'Good' },
  { min: 0.5, color: 'warning', name: 'Fair' },
  { min: 0, color: 'danger', name: 'Low' },
];

const ABOUT = {
  rr:
    'Reciprocal rank: 1 divided by the rank of the topmost click (rank 1 gives 1.0, rank 4 gives 0.25). ' +
    'Its average over searches is MRR.',
  ndcg:
    'Normalised discounted cumulative gain: the gain of the order shown divided by the gain of the same ' +
    'results in their ideal order. Labels come from ubi_judgments; results without one add no gain.',
  ndcgEmpty:
    'No result of this search has a positive relevance label, so there is nothing to normalise against.',
};

/** Hover text for a value that cannot be computed. */
function Empty({ why }: { why: string }) {
  return (
    <EuiToolTip content={why}>
      <EuiTextColor color="subdued" tabIndex={0}>
        n/a
      </EuiTextColor>
    </EuiToolTip>
  );
}

/** A [0, 1] metric as a coloured dot and value; the tooltip names its level and the metric. */
function Metric({
  value,
  about,
  whenEmpty,
}: {
  value: number | null;
  about: string;
  whenEmpty: string;
}) {
  if (value == null) return <Empty why={whenEmpty} />;
  const level = LEVELS.find((l) => value >= l.min) ?? LEVELS[LEVELS.length - 1];
  return (
    <EuiToolTip
      content={
        <>
          <strong>{level.name}</strong> (at least {level.min.toFixed(1)})
          <br />
          {about}
        </>
      }
    >
      <EuiHealth color={level.color} tabIndex={0}>
        {value.toFixed(2)}
      </EuiHealth>
    </EuiToolTip>
  );
}

const rrMetric = (rr: number, clicks: number, topClickRank: number | null) => (
  <Metric
    value={topClickRank != null ? rr : null}
    about={ABOUT.rr}
    whenEmpty={
      clicks ? 'Clicks were recorded without a rank.' : 'Nobody clicked a result of this search.'
    }
  />
);
const ndcgMetric = (v: number | null) => (
  <Metric value={v} about={ABOUT.ndcg} whenEmpty={ABOUT.ndcgEmpty} />
);

/** Column header with its explanation on hover. */
const head = (label: string, help: string) => (
  <EuiToolTip content={help}>
    <span tabIndex={0}>
      {label} <EuiIcon type="questionInCircle" size="s" color="subdued" aria-hidden={true} />
    </span>
  </EuiToolTip>
);

/** The 0-3 relevance scale nDCG reads. */
const GRADES: Array<{ color: HealthColor; meaning: string }> = [
  { color: 'danger', meaning: 'irrelevant' },
  { color: 'warning', meaning: 'marginally relevant' },
  { color: 'primary', meaning: 'relevant' },
  { color: 'success', meaning: 'highly relevant' },
];

/** What the judge said about a grade, for its tooltip. */
function llmNote(j: JudgmentInfo) {
  const scale = j.scale ? JUDGE_SCALES[j.scale] : undefined;
  const g = scale?.grades.find((x) => x.value === j.grade);
  const conf = j.confidence != null ? ` (${Math.round(j.confidence * 100)}% sure)` : '';
  return (
    <>
      <strong>
        {g ? `${g.label}: ${g.meaning}` : `grade ${j.grade}`}
        {conf}
      </strong>
      <br />
      Judged by {j.model} on the {scale?.name ?? j.scale} scale
      {j.relevance != null && `, counted as ${j.relevance} of 3 in nDCG`}.
      {j.reason && (
        <>
          <br />
          {j.reason}
        </>
      )}
    </>
  );
}

function Grade({ j }: { j: JudgmentInfo | null }) {
  if (!j)
    return (
      <Empty why="No label yet: shown for this query fewer than 5 times, and not judged by the LLM judge." />
    );
  if (j.relevance == null)
    return (
      <Empty
        why={`The judge was only ${Math.round((j.confidence ?? 0) * 100)}% sure, below the confidence threshold: left unjudged.`}
      />
    );
  const grade = GRADES[j.relevance];
  return (
    <EuiToolTip
      content={j.source === 'llm' ? llmNote(j) : `Grade ${j.relevance} of 3: ${grade.meaning}.`}
    >
      <EuiHealth color={grade.color} tabIndex={0}>
        {j.relevance}
        {j.source === 'llm' && ' (LLM)'}
      </EuiHealth>
    </EuiToolTip>
  );
}

function SearchFlyout({
  http,
  queryId,
  cutoff,
  judgeOn,
  onClose,
}: {
  http: HttpStart;
  queryId: string;
  cutoff: number;
  judgeOn: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<SearchDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [judging, setJudging] = useState(false);
  const [reloads, setReloads] = useState(0);
  const ltr = useLtr(http, queryId);

  useEffect(() => {
    setData(null);
    http
      .get<SearchDetailResponse>(`${API_BASE}/searches/${encodeURIComponent(queryId)}`)
      .then(setData)
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, queryId, reloads]);

  // results in the order shown, with what happened at each rank
  const results = useMemo(() => {
    if (!data) return [];
    return data.hit_ids.map((id, i) => {
      const evs = data.events.filter((e) => e.event_attributes?.object?.object_id === id);
      const actions: Record<string, number> = {};
      for (const e of evs) actions[e.action_name] = (actions[e.action_name] ?? 0) + 1;
      // UBI stores null ids when object_id_field isn't a _source field (e.g. "_id")
      return {
        rank: i + 1,
        id: id ?? '—',
        judgment: data.judgments[i] ?? null,
        name:
          evs.find((e) => e.event_attributes?.object?.name)?.event_attributes?.object?.name ??
          ltr.ltr?.hits[i]?.text ??
          '',
        actions,
      };
    });
  }, [data, ltr.ltr]);

  const s = data?.search;
  return (
    <EuiFlyout onClose={onClose} size="l" ownFocus aria-labelledby="ubiVisualiserFlyoutTitle">
      <EuiFlyoutHeader hasBorder>
        <EuiTitle size="m">
          <h2 id="ubiVisualiserFlyoutTitle">“{s?.user_query ?? '…'}”</h2>
        </EuiTitle>
        <EuiText size="s" color="subdued">
          {queryId}
        </EuiText>
      </EuiFlyoutHeader>
      <EuiFlyoutBody>
        {error && <EuiCallOut color="danger" title={error} />}
        {s && data && (
          <>
            <EuiDescriptionList
              type="column"
              compressed
              listItems={[
                { title: 'Time', description: fmtTime(s.timestamp) },
                { title: 'User', description: s.client_id || '—' },
                { title: 'Application', description: s.application || '—' },
              ]}
            />
            <EuiSpacer />
            <EuiFlexGroup>
              <EuiFlexItem>
                <EuiStat title={s.results} description="Results" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat title={s.clicks} description="Clicks" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat title={s.top_click_rank ?? '—'} description="Top click" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={s.lowest_click_rank ?? '—'}
                  description="Lowest click"
                  titleSize="s"
                />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={rrMetric(s.rr, s.clicks, s.top_click_rank)}
                  description="Reciprocal rank"
                  titleSize="s"
                />
              </EuiFlexItem>
            </EuiFlexGroup>
            <EuiSpacer size="s" />
            <EuiFlexGroup>
              <EuiFlexItem>
                <EuiStat title={ndcgMetric(s.ndcg)} description={`nDCG@${cutoff}`} titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={`${s.judged} / ${s.results}`}
                  description="Judged results"
                  titleSize="s"
                />
              </EuiFlexItem>
              <EuiFlexItem>
                {judgeOn && s.judged < s.results && (
                  <div>
                    <EuiButton size="s" iconType={RobotIcon} onClick={() => setJudging(true)}>
                      Judge these results
                    </EuiButton>
                  </div>
                )}
              </EuiFlexItem>
            </EuiFlexGroup>
            <EuiSpacer />
            <EuiTitle size="s">
              <h3>Results</h3>
            </EuiTitle>
            <EuiSpacer size="s" />
            <LtrNote {...ltr} />
            {results.length ? (
              <EuiBasicTable
                tableCaption="Results in the order shown, with their relevance and events"
                items={results}
                rowProps={(r) =>
                  r.actions.click ? { style: { background: 'rgba(0, 191, 179, 0.1)' } } : {}
                }
                columns={[
                  { field: 'rank', name: '#', width: '50px' },
                  { field: 'id', name: 'Object id', width: '120px' },
                  { field: 'name', name: 'Name' },
                  {
                    field: 'judgment',
                    name: head(
                      'Relevance',
                      "Judgement for this query and result, 0-3, yours or the LLM judge's. Hover a value for its meaning."
                    ),
                    width: '100px',
                    render: (j: JudgmentInfo | null) => <Grade j={j} />,
                  },
                  {
                    name: 'Events',
                    render: (r: (typeof results)[number]) => <ActionBadges actions={r.actions} />,
                  },
                  ...(ltr.ltr ? ltrColumns<(typeof results)[number]>(ltr.ltr) : []),
                ]}
              />
            ) : (
              <EuiCallOut color="warning" title="This search returned no results" size="s" />
            )}
            <EuiSpacer />
            <EuiTitle size="s">
              <h3>Events</h3>
            </EuiTitle>
            <EuiBasicTable
              tableCaption="Events of this search"
              items={data.events}
              noItemsMessage="No events for this search"
              columns={[
                { field: 'timestamp', name: 'Time', render: fmtTime },
                { field: 'action_name', name: 'Action' },
                {
                  name: 'Position',
                  render: (e: UbiEvent) =>
                    clickRank(
                      e.event_attributes?.position?.ordinal,
                      e.event_attributes?.object?.object_id,
                      data.hit_ids
                    ) ?? '—',
                },
                {
                  name: 'Object',
                  render: (e: UbiEvent) => e.event_attributes?.object?.object_id ?? '—',
                },
              ]}
            />
            {data.query && (
              <>
                <EuiSpacer />
                <EuiTitle size="s">
                  <h3>Query sent to OpenSearch</h3>
                </EuiTitle>
                <EuiCodeBlock language="json" isCopyable>
                  {(() => {
                    try {
                      return JSON.stringify(JSON.parse(data.query), null, 2);
                    } catch {
                      return data.query;
                    }
                  })()}
                </EuiCodeBlock>
              </>
            )}
          </>
        )}
      </EuiFlyoutBody>
      {judging && s && (
        <JudgeModal
          http={http}
          filters={{
            q: '',
            client: '',
            segment: '',
            event: '',
            from: s.timestamp,
            to: s.timestamp,
            id: queryId,
          }}
          onClose={(judgedAny) => {
            setJudging(false);
            if (judgedAny) setReloads((n) => n + 1); // nDCG and relevance change
          }}
        />
      )}
    </EuiFlyout>
  );
}

/**
 * What is open, kept in the URL so it can be linked: ?search=<query_id> (a search's panel),
 * ?view=sessions (the Sessions tab), ?view=sessions&session=<session_id> (a session's panel) and
 * ?view=diversity, ?view=journeys or ?view=attribution (those tabs).
 */
const VIEWS = ['searches', 'sessions', 'diversity', 'journeys', 'attribution'] as const;
type View = (typeof VIEWS)[number];
const VIEW_NAMES: Record<View, string> = {
  searches: 'Searches',
  sessions: 'Sessions',
  diversity: 'Diversity',
  journeys: 'Journeys',
  attribution: 'Attribution',
};

const urlState = (search: string) => {
  const p = new URLSearchParams(search);
  const session = p.get('session');
  return {
    search: p.get('search'),
    session,
    view: (session ? 'sessions' : (VIEWS.find((v) => v === p.get('view')) ?? 'searches')) as View,
  };
};
const urlOf = (view: View, session?: string | null) =>
  view === 'searches'
    ? ''
    : `?view=${view}${session ? `&session=${encodeURIComponent(session)}` : ''}`;

function App({
  http,
  notifications,
  chrome,
  history,
}: {
  http: HttpStart;
  notifications: NotificationsStart;
  chrome: ChromeStart;
  history: ScopedHistory;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [q, setQ] = useState('');
  const [qDraft, setQDraft] = useState(''); // typed; becomes q after a pause
  const [client, setClient] = useState('');
  const [clientDraft, setClientDraft] = useState(''); // typed, applied on Enter
  const [segment, setSegment] = useState<Segment | ''>('');
  const [defaultRange, setDefaultRange] = useState(DEFAULT_GENERAL_SETTINGS.default_range);
  const [event, setEvent] = useState('');
  const [actions, setActions] = useState<string[]>([]);
  const [range, setRange] = useState({ start: DEFAULT_GENERAL_SETTINGS.default_range, end: 'now' });
  const [page, setPage] = useState({ index: 0, size: DEFAULT_GENERAL_SETTINGS.page_size });
  const [cutoff, setCutoff] = useState(DEFAULT_GENERAL_SETTINGS.ndcg_cutoff);
  const [conversion, setConversion] = useState(DEFAULT_GENERAL_SETTINGS.conversion_event);
  const [ready, setReady] = useState(false); // list loads once the saved defaults are applied
  const [judgeOn, setJudgeOn] = useState(false);
  const [features, setFeatures] = useState(DEFAULT_FEATURE_SETTINGS);
  const shown = VIEWS.filter((v) => (v === 'searches' || v === 'sessions' ? true : features[v]));
  const [judging, setJudging] = useState(false);

  const applyGeneral = (g: GeneralSettings) => {
    setRange({ start: g.default_range, end: 'now' });
    setDefaultRange(g.default_range);
    setPage({ index: 0, size: g.page_size });
    setCutoff(g.ndcg_cutoff);
    setConversion(g.conversion_event);
  };

  useEffect(() => {
    http
      .get<SettingsResponse>(`${API_BASE}/settings`)
      .then((r) => {
        applyGeneral(r.general);
        setJudgeOn(r.judge.enabled);
        setFeatures(r.features);
      })
      .catch(() => {}) // unreadable settings: keep the built-in defaults
      .finally(() => setReady(true));
    http
      .get<string[]>(`${API_BASE}/events/actions`)
      .then(setActions)
      .catch(() => {}); // no events index yet: the filter offers only "Any event"
  }, [http]);
  const [data, setData] = useState<SearchListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState(urlState(history.location.search));
  useEffect(() => history.listen((loc) => setUrl(urlState(loc.search))), [history]);
  const { view, search: selected, session } = url;
  useEffect(
    () =>
      chrome.setBreadcrumbs([
        {
          text: PLUGIN_NAME,
          href: history.createHref({ pathname: '/' }),
          onClick: (e) => {
            e.preventDefault();
            history.push({ search: '' });
          },
        },
        { text: VIEW_NAMES[view] },
      ]),
    [chrome, history, view]
  );
  const setView = (v: View) => history.push({ search: urlOf(v) });
  const setSelected = (id: string | null) =>
    history.push({ search: id ? `?search=${encodeURIComponent(id)}` : '' });
  const setSession = (id: string | null) => history.push({ search: urlOf('sessions', id) });

  const latest = useRef(0); // with search-as-you-type, only the newest request may set the list
  const load = useCallback(() => {
    if (!ready) return;
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    http
      .get<SearchListResponse>(`${API_BASE}/searches`, {
        query: {
          q,
          client,
          segment,
          event,
          from: range.start,
          to: range.end,
          page: page.index,
          size: page.size,
        },
      })
      .then((d) => call === latest.current && setData(d))
      .catch((e) => call === latest.current && setError(httpErrorMessage(e)))
      .finally(() => call === latest.current && setLoading(false));
  }, [http, q, client, segment, event, range, page, ready]);

  // search as you type: apply the query 300 ms after the last keystroke
  useEffect(() => {
    if (qDraft === q) return;
    const t = setTimeout(() => {
      setQ(qDraft);
      setPage((p) => ({ ...p, index: 0 }));
    }, 300);
    return () => clearTimeout(t);
  }, [qDraft, q]);

  useEffect(load, [load]);

  const columns: Array<EuiBasicTableColumn<SearchRow>> = [
    {
      field: 'user_query',
      name: 'Query',
      render: (v: string, r: SearchRow) => (
        <EuiLink {...appLink(searchUrl(r.query_id), () => setSelected(r.query_id))}>
          {v || <i>(empty)</i>}
        </EuiLink>
      ),
    },
    {
      field: 'segment',
      name: head(
        'Segment',
        'Head, torso or tail: how often this query was searched in the time range (Settings → Query segments).'
      ),
      width: '90px',
      render: (s: Segment) => (
        // eslint-disable-next-line @elastic/eui/require-href-for-link -- an action (filters the list), not a navigation
        <EuiLink
          onClick={() => {
            setSegment(s);
            setPage((p) => ({ ...p, index: 0 }));
          }}
        >
          {s}
        </EuiLink>
      ),
    },
    { field: 'timestamp', name: 'Time', render: fmtTime, width: '160px' },
    {
      field: 'results',
      name: head('Results', 'How many results the search returned (query_response_hit_ids).'),
      width: '90px',
      render: (n: number) =>
        n ? (
          n
        ) : (
          <EuiBadge color="danger" title="Zero results: the search found nothing for this query">
            0
          </EuiBadge>
        ),
    },
    {
      field: 'clicks',
      name: head('Clicks', 'Click events that came from this search.'),
      width: '80px',
    },
    {
      field: 'top_click_rank',
      name: head('Top click', 'Rank of the highest clicked result; 1 is the top of the list.'),
      width: '100px',
      render: (v: number | null) => v ?? '—',
    },
    {
      field: 'lowest_click_rank',
      name: head(
        'Lowest click',
        'Rank of the lowest clicked result: how far down the user scrolled.'
      ),
      width: '90px',
      render: (v: number | null) => v ?? '—',
    },
    {
      field: 'rr',
      name: head('RR', ABOUT.rr),
      width: '80px',
      render: (rr: number, r: SearchRow) => rrMetric(rr, r.clicks, r.top_click_rank),
    },
    {
      field: 'ndcg',
      name: head(
        `nDCG@${cutoff}`,
        `${ABOUT.ndcg} Only the top ${cutoff} results count; change it in Settings.`
      ),
      width: '95px',
      render: ndcgMetric,
    },
    {
      field: 'judged',
      name: head('Judged', 'Results that have a judgement. nDCG treats the rest as irrelevant.'),
      width: '80px',
      render: (n: number, r: SearchRow) => (r.results ? `${n}/${r.results}` : '—'),
    },
    {
      field: 'actions',
      name: head(
        'Events',
        'Every event from this search (same query_id): clicks, add-to-cart, purchases and others.'
      ),
      render: (a: Record<string, number>) => <ActionBadges actions={a} />,
    },
    {
      field: 'client_id',
      name: 'User',
      render: (v: string) => (
        // eslint-disable-next-line @elastic/eui/require-href-for-link -- an action (opens the panel / filters), not a navigation: renders a <button>
        <EuiLink
          onClick={() => {
            setClient(v);
            setClientDraft(v);
            setPage((p) => ({ ...p, index: 0 }));
          }}
        >
          {v}
        </EuiLink>
      ),
    },
  ];

  return (
    <EuiPage>
      <EuiPageBody>
        <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
          <EuiFlexItem grow={false}>
            <EuiTitle size="l">
              <h1>{PLUGIN_NAME}</h1>
            </EuiTitle>
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
              <EuiFlexItem grow={false}>
                <EuiToolTip content="Settings">
                  <EuiButtonIcon
                    iconType="gear"
                    size="m"
                    aria-label="Settings"
                    onClick={() => setSettingsOpen(true)}
                  />
                </EuiToolTip>
              </EuiFlexItem>
            </EuiFlexGroup>
          </EuiFlexItem>
        </EuiFlexGroup>
        <EuiTabs>
          {shown.map((v) => (
            <EuiTab key={v} isSelected={view === v} onClick={() => setView(v)}>
              {VIEW_NAMES[v]}
            </EuiTab>
          ))}
        </EuiTabs>
        <EuiSpacer />
        {!shown.includes(view) ? (
          ready && ( // before the settings load, a tab may only look turned off
            <EuiCallOut
              size="s"
              title={`The ${VIEW_NAMES[view]} tab is turned off: turn it on in Settings → Features.`}
            />
          )
        ) : view === 'attribution' ? (
          <AttributionView
            http={http}
            defaultRange={defaultRange}
            conversion={conversion}
            onOpenSession={setSession}
            onOpenQuery={(text) => {
              setQDraft(text); // the Searches tab's "Query starts with" filter
              setView('searches');
            }}
            onOpenJourneys={() => setView('journeys')}
          />
        ) : view === 'journeys' ? (
          <JourneysView http={http} defaultRange={defaultRange} onOpenSession={setSession} />
        ) : view === 'diversity' ? (
          <DiversityView http={http} defaultRange={defaultRange} onOpenSession={setSession} />
        ) : view === 'sessions' ? (
          <SessionsView
            http={http}
            defaultRange={defaultRange}
            selected={session}
            onSelect={setSession}
            onOpenSearch={setSelected}
          />
        ) : (
          <>
            <EuiFlexGroup wrap>
              <EuiFlexItem style={{ minWidth: 240 }}>
                <EuiFieldSearch
                  placeholder="Query starts with…"
                  value={qDraft}
                  onChange={(e) => setQDraft(e.target.value)}
                  aria-label="Query starts with"
                  fullWidth
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiFieldSearch
                  placeholder="User (client_id)"
                  value={clientDraft}
                  onChange={(e) => setClientDraft(e.target.value)}
                  onSearch={(v) => {
                    setClient(v);
                    setPage((p) => ({ ...p, index: 0 }));
                  }}
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiSelect
                  aria-label="Query segment"
                  value={segment}
                  options={[
                    { value: '', text: 'All segments' },
                    ...SEGMENTS.map((x) => ({ value: x, text: x[0].toUpperCase() + x.slice(1) })),
                  ]}
                  onChange={(e) => {
                    setSegment(e.target.value as Segment | '');
                    setPage((p) => ({ ...p, index: 0 }));
                  }}
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiSelect
                  aria-label="Searches with this event"
                  value={event}
                  options={[
                    { value: '', text: 'Any event' },
                    ...actions.map((a) => ({ value: a, text: `Has ${a}` })),
                  ]}
                  onChange={(e) => {
                    setEvent(e.target.value);
                    setPage((p) => ({ ...p, index: 0 }));
                  }}
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiSuperDatePicker
                  start={range.start}
                  end={range.end}
                  onTimeChange={({ start, end }) => {
                    setRange({ start, end });
                    setPage((p) => ({ ...p, index: 0 }));
                  }}
                  onRefresh={load}
                  isLoading={loading}
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiToolTip
                  content={
                    judgeOn
                      ? 'Grade results that have no judgement with the LLM judge'
                      : 'The LLM judge is off: turn it on in Settings → LLM-as-judge'
                  }
                >
                  <EuiButton
                    iconType={RobotIcon}
                    isDisabled={!judgeOn}
                    onClick={() => setJudging(true)}
                  >
                    Judge unjudged results
                  </EuiButton>
                </EuiToolTip>
              </EuiFlexItem>
            </EuiFlexGroup>
            <EuiSpacer />
            {error && <EuiCallOut color="danger" title={error} />}
            {data && (
              <EuiFlexGroup>
                <EuiFlexItem grow={false}>
                  <EuiStat title={data.total} description="Searches" titleSize="s" />
                </EuiFlexItem>
                <EuiFlexItem grow={false}>
                  <EuiStat
                    title={
                      <Metric
                        value={data.page_mrr}
                        about="MRR over the searches listed on this page; a search nobody clicked adds 0."
                        whenEmpty="This page lists no searches."
                      />
                    }
                    description="MRR (this page)"
                    titleSize="s"
                  />
                </EuiFlexItem>
                <EuiFlexItem grow={false}>
                  <EuiStat
                    title={
                      <Metric
                        value={data.page_ndcg}
                        about="Average nDCG over the searches on this page that have one."
                        whenEmpty="No search on this page has a positive relevance label."
                      />
                    }
                    description={`nDCG@${cutoff} (this page)`}
                    titleSize="s"
                  />
                </EuiFlexItem>
              </EuiFlexGroup>
            )}
            <EuiSpacer />
            <EuiBasicTable
              tableCaption="Searches recorded by UBI"
              items={data?.searches ?? []}
              columns={columns}
              loading={loading}
              noItemsMessage={loading ? 'Loading…' : 'No searches in ubi_queries for these filters'}
              pagination={{
                pageIndex: page.index,
                pageSize: page.size,
                totalItemCount: Math.min(data?.total ?? 0, 10000), // from+size is capped at 10k
                pageSizeOptions: [...PAGE_SIZES],
              }}
              onChange={({ page: p }: Criteria<SearchRow>) =>
                p && setPage({ index: p.index, size: p.size })
              }
            />
          </>
        )}
        {settingsOpen && (
          <SettingsModal
            http={http}
            notifications={notifications}
            range={{ from: range.start, to: range.end }}
            onClose={() => setSettingsOpen(false)}
            onSaved={(saved) => {
              applyGeneral(saved.general);
              setFeatures(saved.features);
              setJudgeOn(saved.judge.enabled);
            }}
          />
        )}
        {judging && (
          <JudgeModal
            http={http}
            filters={{ q, client, segment, event, from: range.start, to: range.end }}
            pageIds={(data?.searches ?? []).map((r) => r.query_id)}
            onClose={(judgedAny) => {
              setJudging(false);
              if (judgedAny) load(); // nDCG and Judged change
            }}
          />
        )}
        {selected && (
          <SearchFlyout
            key={selected} // a new id remounts: a late response for the previous one can't land
            http={http}
            queryId={selected}
            cutoff={cutoff}
            judgeOn={judgeOn}
            onClose={() => setSelected(null)}
          />
        )}
      </EuiPageBody>
    </EuiPage>
  );
}

export const renderApp = (
  { http, notifications, chrome }: CoreStart,
  { element, history }: AppMountParameters
) => {
  ReactDOM.render(
    <App http={http} notifications={notifications} chrome={chrome} history={history} />,
    element
  );
  return () => ReactDOM.unmountComponentAtNode(element);
};
