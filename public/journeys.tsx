/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EuiAccordion,
  EuiBadge,
  EuiBasicTable,
  EuiCallOut,
  EuiFlexGroup,
  EuiFlexItem,
  EuiLink,
  EuiSelect,
  EuiSpacer,
  EuiStat,
  EuiSuperDatePicker,
  EuiText,
  EuiTitle,
} from '@elastic/eui';
import { HttpStart } from '../../../src/core/public';
import {
  API_BASE,
  ConversionCheck,
  JourneyCohort,
  JourneyMode,
  JourneyPathRow,
  JourneyPreset,
  JourneyReport,
  tokenAction,
  tokenCount,
} from '../common';
import { appLink, sessionUrl } from './links';
import { EventCharts } from './event_charts';
import { httpErrorMessage } from './http_error';

const ACTIONS: Record<string, { label: string; color: string }> = {
  search: { label: 'Search', color: '#6092C0' },
  click: { label: 'Click', color: '#54B399' },
  product_view: { label: 'View', color: '#D6BF57' },
  add_to_cart: { label: 'Cart +', color: '#B9A888' },
  remove_from_cart: { label: 'Cart −', color: '#DA8B45' },
  purchase: { label: 'Purchase', color: '#9170B8' },
  end: { label: 'End', color: '#98A2B3' },
};
const look = (key: string) =>
  ACTIONS[tokenAction(key)] ?? { label: tokenAction(key), color: '#D3DAE6' };
export const tokenLabel = (key: string) =>
  `${look(key).label}${tokenCount(key) > 1 ? ` ×${tokenCount(key)}` : ''}`;
/** Says when the chosen conversion's events cannot appear in paths, and why. */
export function ConversionWarning({ event, c }: { event: string; c: ConversionCheck }) {
  if (c.total === 0)
    return (
      <EuiCallOut
        color="warning"
        iconType="alert"
        size="s"
        title={`No ${event} events in this time range`}
      >
        <p>Every path ends with End. Pick another conversion event or widen the time range.</p>
      </EuiCallOut>
    );
  if (c.no_session === 0) return null;
  const all = c.no_session === c.total;
  return (
    <EuiCallOut
      color="warning"
      iconType="alert"
      size="s"
      title={`${all ? 'None' : `${c.no_session} of ${c.total}`} of the ${event} events in this range ${all ? 'belong' : 'do not belong'} to a session`}
    >
      <p>
        You picked <strong>{event}</strong> as the conversion event, but{' '}
        {all ? `all ${c.total}` : c.no_session} of these events have no session_id, so they cannot
        appear in any path.{' '}
        {c.no_session_linked === 0
          ? 'Their query_id matches no logged search either, so they cannot be connected to a search at all.'
          : `${c.no_session_linked} of them do name a logged search (by query_id); the rest match none.`}{' '}
        {all &&
          `Paths here show no ${event}: that is a gap in the data, not sessions without ${event}.`}
      </p>
    </EuiCallOut>
  );
}

const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;

/** A path as coloured action chips with arrows. */
export function PathChips({ path }: { path: string[] }) {
  return (
    <span style={{ lineHeight: '24px' }}>
      {path.map((t, i) => (
        <span key={i}>
          {i > 0 && ' → '}
          <EuiBadge color={look(t).color}>{tokenLabel(t)}</EuiBadge>
        </span>
      ))}
    </span>
  );
}

const select = <T extends string>(
  label: string,
  value: T,
  options: Array<[T, string]>,
  set: (v: T) => void
) => (
  <EuiFlexItem grow={false} style={{ minWidth: 150 }}>
    <EuiSelect
      aria-label={label}
      prepend={label}
      compressed
      value={value}
      options={options.map(([v, text]) => ({ value: v, text }))}
      onChange={(e) => set(e.target.value as T)}
    />
  </EuiFlexItem>
);

/** The most common action paths per session, purchase rate by path beginning, and their flow. */
export function JourneysView({
  http,
  defaultRange,
  onOpenSession,
}: {
  http: HttpStart;
  defaultRange: string;
  onOpenSession: (id: string) => void;
}) {
  const [range, setRange] = useState({ start: defaultRange, end: 'now' });
  const [cohort, setCohort] = useState<JourneyCohort>('all');
  const [conversion, setConversion] = useState(''); // the event that counts as converting
  const [actions, setActions] = useState<string[]>([]);
  useEffect(() => {
    http
      .get<string[]>(`${API_BASE}/events/actions`, { query: { linked: false } })
      .then(setActions)
      .catch(() => setActions([])); // the select then offers only None
  }, [http]);
  const [minSearches, setMinSearches] = useState('1');
  const [preset, setPreset] = useState<JourneyPreset>('search');
  const [mode, setMode] = useState<JourneyMode>('compressed');
  const [top, setTop] = useState('20');
  const [data, setData] = useState<JourneyReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setRange({ start: defaultRange, end: 'now' }), [defaultRange]);

  const latest = useRef(0); // only the newest request may set the report
  const load = useCallback(() => {
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    http
      .get<JourneyReport>(`${API_BASE}/journeys`, {
        query: {
          from: range.start,
          to: range.end,
          cohort: conversion ? cohort : 'all',
          conversion,
          min_searches: Number(minSearches),
          preset,
          mode,
          top: Number(top),
        },
      })
      .then((d) => call === latest.current && setData(d))
      .catch((e) => {
        if (call !== latest.current) return;
        setData(null); // never leave an earlier analysis on screen under an error
        setError(httpErrorMessage(e));
      })
      .finally(() => call === latest.current && setLoading(false));
  }, [http, range, cohort, conversion, minSearches, preset, mode, top]);
  useEffect(load, [load]);

  const pathColumns = [
    { field: 'path', name: 'Path', render: (p: string[]) => <PathChips path={p} /> },
    { field: 'sessions', name: 'Sessions', width: '90px' },
    { field: 'share', name: 'Share', width: '80px', render: pct },
    {
      field: 'median_searches',
      name: 'Median searches',
      width: '90px',
      render: (v: number | null) => (v == null ? '—' : String(v)),
    },
    {
      field: 'examples',
      name: 'Example sessions',
      width: '220px',
      render: (ids: string[]) =>
        ids.slice(0, 3).map((id) => (
          <EuiLink
            key={id}
            {...appLink(sessionUrl(id), () => onOpenSession(id))}
            title={id}
            style={{ marginRight: 8 }}
          >
            {id.slice(0, 8)}
          </EuiLink>
        )),
    },
  ];

  const excluded = Object.entries(data?.excluded ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <EuiFlexGroup wrap gutterSize="s">
        {select(
          'Conversion',
          conversion,
          [
            ['', 'None'],
            ...actions.filter((a) => a !== 'search').map((a): [string, string] => [a, a]),
          ],
          setConversion
        )}
        {conversion &&
          select(
            'Group',
            cohort,
            [
              ['all', 'All sessions'],
              ['with', 'Converted'],
              ['without', 'Not converted'],
            ],
            setCohort
          )}
        {select(
          'Searches',
          minSearches,
          [
            ['0', 'Any'],
            ['1', '1+'],
            ['2', '2+'],
          ],
          setMinSearches
        )}
        {select(
          'Actions',
          preset,
          [
            ['search', 'Search discovery'],
            ['full', 'Full shopping journey'],
          ],
          setPreset
        )}
        {select(
          'Path',
          mode,
          [
            ['exact', 'Exact'],
            ['compressed', 'Compressed with counts'],
            ['abstract', 'Abstract'],
          ],
          setMode
        )}
        {select(
          'Show',
          top,
          [
            ['10', '10 paths'],
            ['20', '20 paths'],
            ['50', '50 paths'],
          ],
          setTop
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
      <EuiAccordion id="journeysHelp" buttonContent="What this tab shows and how to read it">
        <EuiSpacer size="s" />
        <EuiText size="s">
          <p>
            Each session becomes a path of its actions in time order, from its first action to its
            first <strong>conversion</strong> event (the event you pick as conversion, for example
            purchase or add_to_cart), or to <strong>End</strong> when it has none. End means no more
            recorded events, not that the person gave up. Sessions are counted once, and a session
            belongs to the range when it <em>starts</em> in it; it is then read whole, so no path is
            cut at the range&apos;s edge.
          </p>
          <ul>
            <li>
              <strong>Actions</strong>: Search discovery keeps searches and clicks; Full shopping
              journey adds product views and cart actions. The conversion event is always kept.
              Other actions are left out before paths are built (counted below the numbers).
            </li>
            <li>
              <strong>Path</strong>: Exact keeps every action; Compressed merges repeats with a
              count (Search ×3); Abstract merges repeats without counts, so paths that differ only
              in how often an action repeated group together.
            </li>
            <li>
              <strong>Click ×N right after a search</strong>: clicks recorded with their
              search&apos;s time (as in the Coveo dataset) are one group attached to that search.
              Their order among views or cart actions is unknown, so it is not shown.
            </li>
          </ul>
        </EuiText>
      </EuiAccordion>
      <EuiSpacer size="m" />
      {error && <EuiCallOut color="danger" title={error} />}
      {data?.conversion_check && (
        <>
          <ConversionWarning event={conversion} c={data.conversion_check} />
          <EuiSpacer size="m" />
        </>
      )}
      {data && (
        <>
          <EuiFlexGroup wrap>
            <EuiFlexItem grow={false}>
              <EuiStat title={data.eligible} description="Sessions analysed" titleSize="s" />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiStat title={data.distinct_paths} description="Distinct paths" titleSize="s" />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiStat
                title={data.eligible ? pct(data.shown_sessions / data.eligible) : '—'}
                description={`Covered by the ${data.paths.length} paths shown`}
                titleSize="s"
              />
            </EuiFlexItem>
          </EuiFlexGroup>
          <EuiText size="xs" color="subdued">
            <p>
              {data.started_before} sessions with activity in the range started before it and are
              not counted.{' '}
              {data.proxy > 0 &&
                `${data.proxy} sessions have clicks timed by their search (shown as Click ×N). `}
              {data.tied > 0 &&
                `${data.tied} sessions have actions at the same moment: their order is a fixed tie-break, not observed. `}
              {excluded.length > 0 &&
                `Left out: ${excluded.map(([a, n]) => `${a} ${n}`).join(', ')}.`}
            </p>
          </EuiText>
        </>
      )}
      <EuiSpacer />
      <EuiTitle size="xs">
        <h3>Most common paths</h3>
      </EuiTitle>
      <EuiSpacer size="s" />
      <EuiBasicTable<JourneyPathRow>
        tableCaption="Most common action paths"
        items={data?.paths ?? []}
        columns={pathColumns}
        loading={loading}
        noItemsMessage={loading ? 'Loading…' : 'No sessions for these filters'}
      />
      <EuiSpacer />
      <EventCharts http={http} from={range.start} to={range.end} />
    </>
  );
}
