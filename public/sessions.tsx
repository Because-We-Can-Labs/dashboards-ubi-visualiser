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
  EuiBasicTableColumn,
  EuiCallOut,
  EuiFlexGroup,
  EuiFlexItem,
  EuiFlyout,
  EuiFlyoutBody,
  EuiFlyoutHeader,
  EuiLink,
  EuiSelect,
  EuiSpacer,
  EuiStat,
  EuiSuperDatePicker,
  EuiText,
  EuiTextColor,
  EuiTitle,
} from '@elastic/eui';
import { Axis, Chart, LineSeries, Position, ScaleType, Settings } from '@elastic/charts';
import { HttpStart } from '../../../src/core/public';
import {
  API_BASE,
  PAGE_SIZES,
  SessionDetailResponse,
  SessionListResponse,
  SessionAttribution,
  SessionRow,
  SessionSort,
  TimelineItem,
} from '../common';
import { ActionBadges } from './badges';
import { appLink, searchUrl, sessionUrl } from './links';
import { httpErrorMessage } from './http_error';

const fmtTime = (ts: string) => new Date(ts).toLocaleString();
const short = (id?: string) => (id ? id.slice(0, 12) : '');
const dash = (v: number | null | undefined) => (v == null ? '—' : String(v));

export function fmtDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const MIN_SEARCHES = [
  { value: '0', text: 'Any number of searches' },
  { value: '1', text: '1+ searches' },
  { value: '2', text: '2+ searches' },
  { value: '5', text: '5+ searches' },
];

/** Sessions (UBI session_id) with their searches and events, newest first. */
export function SessionsView({
  http,
  defaultRange,
  selected,
  onSelect: setSelected,
  onOpenSearch,
}: {
  http: HttpStart;
  defaultRange: string;
  selected: string | null; // the session whose panel is open: kept in the URL by the app
  onSelect: (id: string | null) => void;
  onOpenSearch: (queryId: string) => void; // opens a search's panel in the search view
}) {
  const [range, setRange] = useState({ start: defaultRange, end: 'now' });
  const [minSearches, setMinSearches] = useState('0');
  const [event, setEvent] = useState('');
  const [actions, setActions] = useState<string[]>([]);
  const [page, setPage] = useState({ index: 0, size: 50 });
  const [sort, setSort] = useState<{ field: SessionSort; direction: 'asc' | 'desc' }>({
    field: 'start',
    direction: 'desc',
  });
  const [data, setData] = useState<SessionListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setRange({ start: defaultRange, end: 'now' }), [defaultRange]);
  useEffect(() => {
    http
      .get<string[]>(`${API_BASE}/events/actions`, { query: { linked: false } })
      .then(setActions)
      .catch(() => {}); // no events index: only "Any event"
  }, [http]);

  const latest = useRef(0); // only the newest request may set the list
  const load = useCallback(() => {
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    http
      .get<SessionListResponse>(`${API_BASE}/sessions`, {
        query: {
          from: range.start,
          to: range.end,
          min_searches: Number(minSearches),
          event,
          sort: sort.field,
          direction: sort.direction,
          page: page.index,
          size: page.size,
        },
      })
      .then((d) => call === latest.current && setData(d))
      .catch((e) => call === latest.current && setError(httpErrorMessage(e)))
      .finally(() => call === latest.current && setLoading(false));
  }, [http, range, minSearches, event, sort, page]);
  useEffect(load, [load]);

  const first = () => setPage((p) => ({ ...p, index: 0 }));
  const columns: Array<EuiBasicTableColumn<SessionRow>> = [
    {
      field: 'session_id',
      name: 'Session',
      width: '140px',
      render: (id: string) => (
        <EuiLink {...appLink(sessionUrl(id), () => setSelected(id))} title={id}>
          {short(id)}
        </EuiLink>
      ),
    },
    { field: 'start', name: 'Start', width: '180px', sortable: true, render: fmtTime },
    {
      field: 'duration_ms',
      name: 'Duration',
      width: '100px',
      sortable: true,
      render: fmtDuration,
    },
    { field: 'searches', name: 'Searches', width: '90px', sortable: true },
    {
      field: 'actions',
      name: 'Events',
      render: (a: Record<string, number>) => <ActionBadges actions={a} of="this session" />,
    },
  ];

  return (
    <>
      <EuiFlexGroup wrap>
        <EuiFlexItem grow={false}>
          <EuiSelect
            aria-label="Searches per session"
            value={minSearches}
            options={MIN_SEARCHES}
            onChange={(e) => {
              setMinSearches(e.target.value);
              first();
            }}
          />
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiSelect
            aria-label="Sessions with this event"
            value={event}
            options={[
              { value: '', text: 'Any event' },
              ...actions.map((a) => ({ value: a, text: `Has ${a}` })),
            ]}
            onChange={(e) => {
              setEvent(e.target.value);
              first();
            }}
          />
        </EuiFlexItem>
        <EuiFlexItem>
          <EuiSuperDatePicker
            start={range.start}
            end={range.end}
            onTimeChange={({ start, end }) => {
              setRange({ start, end });
              first();
            }}
            onRefresh={load}
            isLoading={loading}
          />
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiSpacer />
      {error && <EuiCallOut color="danger" title={error} />}
      {data?.truncated && (
        <EuiCallOut
          size="s"
          color="warning"
          title="Only the newest 5000 sessions in this time range are listed and filtered: narrow the time range to see older ones."
        />
      )}
      {data && (
        <EuiFlexGroup>
          <EuiFlexItem grow={false}>
            <EuiStat title={data.total} description="Sessions" titleSize="s" />
          </EuiFlexItem>
          {(
            [
              ['Min duration', data.min_duration_ms],
              ['Median duration', data.median_duration_ms],
              ['Max duration', data.max_duration_ms],
            ] as const
          ).map(([label, ms]) => (
            <EuiFlexItem grow={false} key={label}>
              <EuiStat
                title={ms == null ? '—' : fmtDuration(ms)}
                description={label}
                titleSize="s"
              />
            </EuiFlexItem>
          ))}
          <EuiFlexItem grow={false}>
            <EuiStat
              title={dash(data.median_searches)}
              description="Median searches"
              titleSize="s"
            />
          </EuiFlexItem>
        </EuiFlexGroup>
      )}
      <EuiSpacer />
      <EuiBasicTable
        tableCaption="Sessions recorded by UBI"
        items={data?.sessions ?? []}
        columns={columns}
        loading={loading}
        noItemsMessage={
          loading
            ? 'Loading…'
            : 'No sessions for these filters (UBI session_id is optional: an application may not send it)'
        }
        pagination={{
          pageIndex: page.index,
          pageSize: page.size,
          totalItemCount: data?.total ?? 0,
          pageSizeOptions: [...PAGE_SIZES],
        }}
        sorting={{ sort }}
        onChange={({ page: p, sort: s }: Criteria<SessionRow>) => {
          if (s && (s.field !== sort.field || s.direction !== sort.direction)) {
            setSort({ field: s.field as SessionSort, direction: s.direction });
            setPage((old) => ({ ...old, index: 0 }));
          } else if (p) setPage({ index: p.index, size: p.size });
        }}
      />
      {selected && (
        <SessionFlyout
          key={selected}
          http={http}
          id={selected}
          onClose={() => setSelected(null)}
          onOpenSearch={onOpenSearch}
        />
      )}
    </>
  );
}

const pp = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)} pp`;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
// credit adds up to 1 in a converted session and is 0 in all others
const convertedOf = (a: SessionAttribution) => a.points.some((p) => p.credit > 0);

/** The model's chance of a conversion after each search of the session. */
function AttributionCurve({ a }: { a: SessionAttribution }) {
  const data = [
    { x: 'Start', p: a.base * 100 },
    ...a.points.map((p) => ({ x: `#${p.n}`, p: p.p_after * 100 })),
  ];
  return (
    <>
      <EuiTitle size="xs">
        <h3>Predicted chance of a conversion</h3>
      </EuiTitle>
      <EuiText size="xs" color="subdued">
        <p>
          After each search, from attribution model <strong>{a.model_version}</strong>
          {a.model_versions.length > 1 &&
            ` (the version with most searches here; ${a.model_versions.length - 1} more in the index)`}
          .{' '}
          {convertedOf(a)
            ? 'This session ended in a conversion: its searches share 100% credit for it.'
            : 'This session did not end in a conversion, so there is no credit to share: the curve only shows how the chance moved.'}
        </p>
      </EuiText>
      <Chart size={{ height: 200 }}>
        <Settings showLegend={false} />
        <Axis id="x" position={Position.Bottom} />
        <Axis
          id="y"
          position={Position.Left}
          domain={{ min: 0, max: 100 }}
          tickFormat={(v) => `${v}%`}
        />
        <LineSeries
          id="p"
          name="Predicted chance of a conversion"
          color="#54B399"
          xScaleType={ScaleType.Ordinal}
          yScaleType={ScaleType.Linear}
          xAccessor="x"
          yAccessors={['p']}
          data={data}
        />
      </Chart>
      <EuiSpacer />
    </>
  );
}

/** How to read the attribution curve and the timeline's Attribution column. */
function AttributionHelp({ a }: { a: SessionAttribution }) {
  return (
    <EuiAccordion id="attributionCurveHelp" buttonContent="How to read this">
      <EuiText size="s">
        <ul>
          <li>
            <strong>Start</strong> ({pct(a.base)}) is the chance the model gives before the
            session&apos;s first search: about how often a session with a search ends in a
            conversion at all. It is the first search&apos;s &ldquo;before&rdquo; value in the
            attribution index.
          </li>
          <li>
            <strong>#1, #2…</strong> are the chance right after each search; the number is the
            Search # in the timeline below.
          </li>
          <li>
            <strong>pp</strong> (percentage points) in the timeline is the change from the point
            before: +4 pp means, for example, 7% → 11%. Green is a rise, red a fall.
          </li>
          <li>
            <strong>Credit</strong> exists only in sessions that ended in a conversion: 100% for the
            conversion, split among the searches in proportion to how much each raised the chance. A
            search that lowered it gets 0%. If none raised it, the last search gets everything.
          </li>
          <li>This is what the model predicts, not proof that a search caused the conversion.</li>
        </ul>
      </EuiText>
    </EuiAccordion>
  );
}

function SessionFlyout({
  http,
  id,
  onClose,
  onOpenSearch,
}: {
  http: HttpStart;
  id: string;
  onClose: () => void;
  onOpenSearch: (queryId: string) => void;
}) {
  const [d, setD] = useState<SessionDetailResponse | null>(null);
  const searchLink = (n?: number | null) => {
    const s = n == null ? undefined : d?.searches[n - 1];
    return s ? (
      <EuiLink
        {...appLink(searchUrl(s.query_id), () => onOpenSearch(s.query_id))}
        title="Open this search"
      >
        {n}
      </EuiLink>
    ) : (
      dash(n)
    );
  };
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    http
      .get<SessionDetailResponse>(`${API_BASE}/sessions/${encodeURIComponent(id)}`)
      .then(setD)
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, id]);

  const timelineColumns: Array<EuiBasicTableColumn<TimelineItem>> = [
    {
      name: 'Time',
      render: (t: TimelineItem) => (
        <span title={t.proxy_time ? 'Time of its search: the click time was not recorded' : ''}>
          {fmtTime(t.timestamp)}
          {t.proxy_time ? ' *' : ''}
        </span>
      ),
    },
    {
      name: 'Event',
      render: (t: TimelineItem) => {
        const s = t.action === 'search' && t.search ? d?.searches[t.search - 1] : undefined;
        return s ? (
          <EuiBadge
            color="primary"
            onClick={() => onOpenSearch(s.query_id)}
            onClickAriaLabel={`Open search ${t.search}`}
          >
            search
          </EuiBadge>
        ) : (
          <ActionBadges actions={{ [t.action]: 1 }} of="this session" />
        );
      },
    },
    {
      name: 'Product / query',
      render: (t: TimelineItem) =>
        t.action === 'search' && t.search ? (
          d?.searches[t.search - 1]?.user_query || <i>(empty)</i>
        ) : (
          <span title={t.object_id}>{short(t.object_id) ?? t.text}</span>
        ),
    },
    { field: 'search', name: 'Search #', render: searchLink },
    ...(d?.attribution
      ? [
          {
            name: 'Attribution',
            render: (t: TimelineItem) => {
              const p =
                t.action === 'search' ? d.attribution!.points.find((x) => x.n === t.search) : null;
              return p ? (
                <span>
                  <EuiTextColor color={p.delta < 0 ? 'danger' : 'success'}>
                    <strong>{pp(p.delta)}</strong>
                  </EuiTextColor>{' '}
                  {convertedOf(d.attribution!) ? (
                    `· credit ${Math.round(p.credit * 100)}%`
                  ) : (
                    <EuiTextColor color="subdued">· no conversion, no credit</EuiTextColor>
                  )}
                </span>
              ) : (
                ''
              );
            },
          },
        ]
      : []),
  ];

  return (
    <EuiFlyout onClose={onClose} size="l" ownFocus aria-labelledby="ubiSessionFlyoutTitle">
      <EuiFlyoutHeader hasBorder>
        <EuiTitle size="s">
          <h2 id="ubiSessionFlyoutTitle">Session</h2>
        </EuiTitle>
        <EuiText size="xs" color="subdued">
          {id}
        </EuiText>
      </EuiFlyoutHeader>
      <EuiFlyoutBody>
        {error && <EuiCallOut color="danger" title={error} />}
        {d && (
          <>
            {d.truncated && (
              <EuiCallOut
                size="s"
                color="warning"
                title="This session has more than 5000 searches or events: only the first are shown."
              />
            )}
            <EuiFlexGroup>
              <EuiFlexItem grow={false}>
                <EuiStat title={d.searches.length} description="Searches" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiStat
                  title={d.distinct_returned}
                  description="Distinct products returned"
                  titleSize="s"
                />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiStat title={d.purchases.length} description="Purchases" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiStat
                  title={d.purchases.filter((p) => p.first_returned != null).length}
                  description="Purchases returned by an earlier search"
                  titleSize="s"
                />
              </EuiFlexItem>
            </EuiFlexGroup>
            <EuiSpacer />
            {d.attribution && <AttributionCurve a={d.attribution} />}
            <EuiTitle size="xs">
              <h3>
                Timeline{' '}
                {d.timeline.some((t) => t.proxy_time) && (
                  <EuiBadge color="hollow">* time of its search</EuiBadge>
                )}
              </h3>
            </EuiTitle>
            <EuiBasicTable
              tableCaption="Timeline of this session"
              items={d.timeline}
              columns={timelineColumns}
            />
            {d.attribution && (
              <>
                <EuiSpacer />
                <AttributionHelp a={d.attribution} />
              </>
            )}
          </>
        )}
      </EuiFlyoutBody>
    </EuiFlyout>
  );
}
