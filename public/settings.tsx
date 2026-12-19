/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import {
  EuiBasicTable,
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiFieldNumber,
  EuiFieldPassword,
  EuiFlexGroup,
  EuiFlexItem,
  EuiFieldText,
  EuiForm,
  EuiFormRow,
  EuiIcon,
  EuiLoadingSpinner,
  EuiModal,
  EuiModalBody,
  EuiModalFooter,
  EuiModalHeader,
  EuiModalHeaderTitle,
  EuiSelect,
  EuiSpacer,
  EuiSwitch,
  EuiCheckbox,
  EuiComboBox,
  EuiTabbedContent,
  EuiText,
  EuiTextArea,
} from '@elastic/eui';
import { HttpStart, NotificationsStart } from '../../../src/core/public';
import {
  API_BASE,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_INDICES,
  ubiIndexNames,
  DEFAULT_JUDGE_PROMPT,
  DEFAULT_JUDGE_SETTINGS,
  DEFAULT_FEATURE_SETTINGS,
  DEFAULT_SEGMENT_SETTINGS,
  FeatureSettings,
  FrequencyResponse,
  GeneralSettings,
  Indices,
  JUDGE_API_KEY_ENV,
  JUDGE_SCALE_IDS,
  JUDGE_SCALES,
  JudgeProvider,
  JudgeScale,
  JudgeSettings,
  KeyedProvider,
  KeySource,
  KeyStatus,
  LtrModel,
  LtrResponse,
  PAGE_SIZES,
  SegmentSettings,
  segmentSummaries,
  SegmentSummary,
  Settings,
  SettingsResponse,
  validateGeneralSettings,
  validateIndices,
  validateJudgeSettings,
  validateSegmentSettings,
} from '../common';
import { httpErrorMessage } from './http_error';

const PROVIDERS: Array<{ value: JudgeProvider; text: string; model: string }> = [
  { value: 'anthropic', text: 'Anthropic API', model: DEFAULT_JUDGE_SETTINGS.model },
  { value: 'openai', text: 'OpenAI or compatible (Ollama, vLLM…)', model: '' },
  // a pinned version keeps the confidence threshold meaningful; jev-latest moves with releases
  { value: 'typesafe', text: 'TypeSafe Jev (decision model)', model: 'jev-1.14.0' },
];

const INDEX_FIELDS: Array<{ key: keyof Indices; label: string; help: string }> = [
  {
    key: 'prefix',
    label: 'UBI data prefix',
    help: 'The UBI indices are named after it: <prefix>_queries, <prefix>_events, <prefix>_judgments and <prefix>_attribution. ubi gives the UBI plugin defaults.',
  },
  {
    key: 'queries',
    label: 'Queries index',
    help: 'Searches the UBI plugin records. Follows the prefix.',
  },
  {
    key: 'events',
    label: 'Events index',
    help: 'Clicks and other events your application sends. Follows the prefix.',
  },
  {
    key: 'judgments',
    label: 'Judgements index',
    help: 'Relevance judgements: written by you and by the LLM judge. Follows the prefix.',
  },
  {
    key: 'attribution',
    label: 'Attribution index',
    help: 'Credit per search from an offline attribution model, read by the Attribution tab. Follows the prefix: point an alias with this name at the index the model wrote.',
  },
  {
    key: 'docs_index',
    label: 'Documents index',
    help: 'Your product catalogue, since UBI only stores ids: product names in a search, LTR scores by feature and the LLM judge read it.',
  },
  {
    key: 'docs_id_field',
    label: 'Document id field',
    help: "The field in the documents index that holds UBI's object id; _id for the document id.",
  },
  {
    key: 'docs_fields',
    label: 'Document text fields',
    help: 'Comma-separated fields that name each result in a search and for the judge, e.g. title,description.',
  },
];

const DERIVED: Array<keyof Indices> = ['queries', 'events', 'judgments', 'attribution']; // from the prefix

function IndicesTab({
  indices,
  set,
  judgeOn,
}: {
  indices: Indices;
  set: (i: Indices) => void;
  judgeOn: boolean;
}) {
  const problems = validateIndices(indices, judgeOn);
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      {INDEX_FIELDS.map(({ key, label, help }) => (
        <EuiFormRow key={key} label={label} helpText={help}>
          <EuiFieldText
            value={indices[key]}
            placeholder={DEFAULT_INDICES[key] || 'products'}
            readOnly={DERIVED.includes(key)}
            onChange={(e) => {
              const v = e.target.value.trim();
              set(
                key === 'prefix'
                  ? { ...indices, prefix: v, ...ubiIndexNames(v) }
                  : { ...indices, [key]: v }
              );
            }}
          />
        </EuiFormRow>
      ))}
    </EuiForm>
  );
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function SegmentsTab({
  http,
  range,
  segments,
  set,
}: {
  http: HttpStart;
  range: { from: string; to: string };
  segments: SegmentSettings;
  set: (s: SegmentSettings) => void;
}) {
  const [freqs, setFreqs] = useState<FrequencyResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { from, to } = range;
  useEffect(() => {
    http
      .get<FrequencyResponse>(`${API_BASE}/segments/frequencies`, { query: { from, to } })
      .then(setFreqs)
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, from, to]);
  const problems = validateSegmentSettings(segments);
  const cut = (key: keyof SegmentSettings, label: string, help: string) => (
    <EuiFormRow label={label} helpText={help}>
      <EuiFieldNumber
        value={segments[key]}
        min={1}
        max={99}
        append="%"
        onChange={(e) => set({ ...segments, [key]: e.target.valueAsNumber || 0 })}
      />
    </EuiFormRow>
  );
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      <EuiText size="s" color="subdued">
        <p>
          Queries ranked by how often they were searched. Head is the most searched queries that
          together make the first part of all searches, torso the next part, tail the rest. Queries
          searched equally often always land in the same segment.
        </p>
      </EuiText>
      <EuiSpacer size="m" />
      {cut('head', 'Head: share of all searches', 'Default 33%.')}
      {cut('torso', 'Torso: share of all searches after the head', 'Default 34%.')}
      <EuiText size="s">
        <p>Tail: the remaining {Math.max(0, 100 - segments.head - segments.torso)}%.</p>
      </EuiText>
      <EuiSpacer size="m" />
      {error && <EuiCallOut color="danger" size="s" title={error} />}
      {freqs && !problems.length && (
        <>
          <EuiBasicTable
            tableCaption={`Query segments for ${from} to ${to}`}
            items={segmentSummaries(freqs.counts, segments)}
            columns={[
              { field: 'segment', name: 'Segment' },
              {
                name: 'Searched',
                render: (r: SegmentSummary) =>
                  r.freq_min === null
                    ? '—'
                    : r.freq_min === r.freq_max
                      ? `${r.freq_min}×`
                      : `${r.freq_min}–${r.freq_max}×`,
              },
              {
                name: 'Queries',
                render: (r: SegmentSummary) => `${r.queries} (${pct(r.query_share)})`,
              },
              {
                field: 'traffic_share',
                name: 'Share of searches',
                render: (x: number) => pct(x),
              },
            ]}
          />
          <EuiText size="xs" color="subdued">
            <p>
              For the time range of the search list, {from} to {to}.
              {freqs.approximate && ' Only the 10000 most searched queries are counted.'}
            </p>
          </EuiText>
        </>
      )}
    </EuiForm>
  );
}

/** Which tabs the page shows: Searches and Sessions always, the analyses when ticked. */
function FeaturesTab({
  features,
  set,
}: {
  features: FeatureSettings;
  set: (f: FeatureSettings) => void;
}) {
  const box = (id: string, label: string, checked: boolean, onChange?: (v: boolean) => void) => (
    <EuiCheckbox
      id={`ubiFeature-${id}`}
      label={label}
      checked={checked}
      disabled={!onChange}
      onChange={(e) => onChange?.(e.target.checked)}
    />
  );
  return (
    <>
      <EuiSpacer size="m" />
      <EuiFormRow label="Tabs to show" helpText="Searches and Sessions are always shown.">
        <>
          {box('searches', 'Searches', true)}
          {box('sessions', 'Sessions', true)}
          {box('diversity', 'Diversity', features.diversity, (diversity) =>
            set({ ...features, diversity })
          )}
          {box('journeys', 'Journeys', features.journeys, (journeys) =>
            set({ ...features, journeys })
          )}
          {box(
            'attribution',
            'Attribution (preview, fictional data)',
            features.attribution,
            (attribution) => set({ ...features, attribution })
          )}
        </>
      </EuiFormRow>
    </>
  );
}

function GeneralTab({
  general,
  set,
  actions,
}: {
  general: GeneralSettings;
  set: (g: GeneralSettings) => void;
  actions: string[]; // action names in the saved events index
}) {
  const events = [
    ...new Set([DEFAULT_GENERAL_SETTINGS.conversion_event, ...actions, general.conversion_event]),
  ].filter(Boolean);
  const setEvent = (v: string) => set({ ...general, conversion_event: v.trim() });
  const problems = validateGeneralSettings(general);
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      <EuiFormRow
        label="Default time range"
        helpText="Where the search list starts when the page opens, as date math: now-24h, now-7d, now-30d…"
      >
        <EuiFieldText
          value={general.default_range}
          onChange={(e) => set({ ...general, default_range: e.target.value })}
        />
      </EuiFormRow>
      <EuiFormRow
        label="Rows per page"
        helpText="How many searches the list shows per page when it opens."
      >
        <EuiSelect
          options={PAGE_SIZES.map((n) => ({ value: n, text: String(n) }))}
          value={general.page_size}
          onChange={(e) => set({ ...general, page_size: Number(e.target.value) })}
        />
      </EuiFormRow>
      <EuiFormRow
        label="nDCG cutoff"
        helpText="nDCG scores only the top this many results of each search (nDCG@k)."
      >
        <EuiFieldNumber
          min={1}
          max={100}
          value={general.ndcg_cutoff}
          onChange={(e) => set({ ...general, ndcg_cutoff: e.target.valueAsNumber })}
        />
      </EuiFormRow>
      <EuiFormRow
        label="Conversion event"
        helpText="The action_name that counts as a conversion: purchase, apply, download… The list holds the actions in your events index; type another to use it. The Attribution tab's journey patterns use it; the attribution model must be scored for the same event."
      >
        <EuiComboBox
          aria-label="Conversion event"
          placeholder="Pick an event or type one"
          singleSelection={{ asPlainText: true }}
          options={events.map((label) => ({ label }))}
          selectedOptions={general.conversion_event ? [{ label: general.conversion_event }] : []}
          onChange={(o) => setEvent(o[0]?.label ?? '')}
          onCreateOption={setEvent}
          customOptionText="Use {searchValue}"
        />
      </EuiFormRow>
    </EuiForm>
  );
}

const KEY_SOURCE: Record<'stored' | 'env' | 'none', string> = {
  stored: 'A key is stored for this provider',
  env: `Using ${JUDGE_API_KEY_ENV} from the Dashboards environment`,
  none: 'No API key',
};

/** Write-only key entry: the stored key is never shown, only whether there is one. */
function ApiKeyField({
  http,
  provider,
  source,
  onChange,
}: {
  http: HttpStart;
  provider: KeyedProvider;
  source: KeySource;
  onChange: (k: KeyStatus) => void;
}) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `${API_BASE}/api_keys/${provider}`;
  const send = async (request: Promise<KeyStatus>) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await request);
      setKey('');
    } catch (e) {
      setError(httpErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <EuiCallOut
        size="s"
        color={source ? 'success' : 'warning'}
        iconType={source ? 'check' : 'alert'}
        title={KEY_SOURCE[source ?? 'none']}
      >
        <p>
          Stored keys are saved unencrypted in the ubi_visualiser_settings index: anyone who can
          read that index can read them. The key is saved right away, not with the Save button.
        </p>
      </EuiCallOut>
      <EuiSpacer size="s" />
      <EuiFlexGroup gutterSize="s" responsive={false}>
        <EuiFlexItem>
          <EuiFieldPassword
            type="dual"
            placeholder={source === 'stored' ? 'Enter a new key to replace it' : 'API key'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="off"
            aria-label="API key"
          />
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiButton
            size="s"
            isLoading={busy}
            isDisabled={!key.trim()}
            onClick={() =>
              send(http.put<KeyStatus>(url, { body: JSON.stringify({ api_key: key }) }))
            }
          >
            Store key
          </EuiButton>
        </EuiFlexItem>
        {source === 'stored' && (
          <EuiFlexItem grow={false}>
            <EuiButtonEmpty
              size="s"
              color="danger"
              isDisabled={busy}
              onClick={() => send(http.delete<KeyStatus>(url))}
            >
              Remove
            </EuiButtonEmpty>
          </EuiFlexItem>
        )}
      </EuiFlexGroup>
      {error && (
        <EuiText size="s" color="danger">
          {error}
        </EuiText>
      )}
    </>
  );
}

function JudgeTab({
  judge,
  set,
  keys,
  onKeys,
  http,
}: {
  judge: JudgeSettings;
  set: (j: JudgeSettings) => void;
  keys: KeyStatus;
  onKeys: (k: KeyStatus) => void;
  http: HttpStart;
}) {
  const problems = validateJudgeSettings(judge);
  const field = <K extends keyof JudgeSettings>(key: K, value: JudgeSettings[K]) =>
    set({ ...judge, [key]: value });
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      <EuiText size="s" color="subdued">
        <p>
          A model grades each result of a search for its query, on the scale chosen below. Run it
          with Judge unjudged results on the search list.
        </p>
      </EuiText>
      <EuiSpacer size="m" />
      <EuiFormRow>
        <EuiSwitch
          label="Enable the LLM judge"
          checked={judge.enabled}
          onChange={(e) => field('enabled', e.target.checked)}
        />
      </EuiFormRow>
      {judge.enabled && (
        <>
          <EuiFormRow label="Provider">
            <EuiSelect
              options={PROVIDERS.map(({ value, text }) => ({ value, text }))}
              value={judge.provider}
              onChange={(e) => {
                const provider = e.target.value as JudgeProvider;
                // model ids differ per provider, so switching resets it to that provider's default
                set({
                  ...judge,
                  provider,
                  model: PROVIDERS.find((p) => p.value === provider)?.model ?? '',
                });
              }}
            />
          </EuiFormRow>
          <EuiFormRow label="Model" helpText="The provider's model id.">
            <EuiFieldText value={judge.model} onChange={(e) => field('model', e.target.value)} />
          </EuiFormRow>
          {judge.provider === 'openai' && (
            <EuiFormRow
              label="Base URL"
              helpText="https://api.openai.com/v1, or a compatible API such as http://ollama:11434/v1"
            >
              <EuiFieldText
                value={judge.base_url}
                onChange={(e) => field('base_url', e.target.value)}
              />
            </EuiFormRow>
          )}
          {judge.provider === 'typesafe' && (
            <EuiFormRow
              label="Confidence threshold"
              helpText={
                'Jev returns a probability for each grade. A result whose chosen grade is less ' +
                'likely than this stays unjudged instead of getting an uncertain grade. 0 keeps every grade.'
              }
            >
              <EuiFieldNumber
                min={0}
                max={1}
                step={0.01}
                value={judge.min_confidence}
                onChange={(e) => field('min_confidence', e.target.valueAsNumber || 0)} // empty means 0
              />
            </EuiFormRow>
          )}
          <EuiFormRow label="Credentials">
            <ApiKeyField
              http={http}
              provider={judge.provider}
              source={keys[judge.provider]}
              onChange={onKeys}
            />
          </EuiFormRow>
          <EuiFormRow
            label="Grading scale"
            helpText={
              <>
                {JUDGE_SCALES[judge.scale].grades.map((g) => (
                  <div key={g.value}>
                    <strong>
                      {g.value} {g.label}
                    </strong>
                    : {g.meaning}
                  </div>
                ))}
              </>
            }
          >
            <EuiSelect
              options={JUDGE_SCALE_IDS.map((id) => ({ value: id, text: JUDGE_SCALES[id].name }))}
              value={judge.scale}
              onChange={(e) => field('scale', e.target.value as JudgeScale)}
            />
          </EuiFormRow>
          <EuiFormRow
            label={judge.provider === 'typesafe' ? 'Instructions' : 'Prompt'}
            helpText={
              judge.provider === 'typesafe'
                ? 'Jev writes no text: it gets this as the question and picks one grade of the scale per result. {query}, {results} and {scale} are filled in for each search.'
                : '{query}, {results} and {scale} (the grades above) are filled in for each search.'
            }
            fullWidth
            labelAppend={
              <EuiButtonEmpty size="xs" onClick={() => field('prompt', DEFAULT_JUDGE_PROMPT)}>
                Reset to default
              </EuiButtonEmpty>
            }
          >
            <EuiTextArea
              fullWidth
              rows={14}
              value={judge.prompt}
              onChange={(e) => field('prompt', e.target.value)}
              style={{ fontFamily: 'monospace', fontSize: 12 }}
            />
          </EuiFormRow>
        </>
      )}
    </EuiForm>
  );
}

// read-only: the models in the opensearch-ltr feature store
function LtrTab({ models }: { models: LtrModel[] }) {
  return (
    <>
      <EuiSpacer size="m" />
      <EuiBasicTable
        tableCaption="Learning to Rank models"
        items={models}
        noItemsMessage="No models in the LTR feature store."
        columns={[
          { field: 'name', name: 'Model' },
          { field: 'feature_set', name: 'Feature set' },
          { name: 'Features', render: (m: LtrModel) => m.features.join(', ') },
          { field: 'type', name: 'Type' },
        ]}
      />
    </>
  );
}

// a tab whose fields are invalid is marked, since its errors are hidden while another tab is open
const tabName = (label: string, problems: string[]) =>
  problems.length ? (
    <>
      {label} <EuiIcon type="alert" color="danger" size="s" aria-label="has errors" />
    </>
  ) : (
    label
  );

interface Props {
  http: HttpStart;
  notifications: NotificationsStart;
  range: { from: string; to: string }; // the search list's, for the segments preview
  onClose: () => void;
  onSaved: (settings: Settings) => void;
}

export function SettingsModal({ http, notifications, range, onClose, onSaved }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [keys, setKeys] = useState<KeyStatus>({ anthropic: null, openai: null, typesafe: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ltr, setLtr] = useState<LtrResponse | null>(null);
  const [actions, setActions] = useState<string[]>([]);

  useEffect(() => {
    // no list when this fails: the field still takes a typed event
    http
      .get<string[]>(`${API_BASE}/events/actions`, { query: { linked: false } })
      .then(setActions, () => setActions([]));
  }, [http]);

  useEffect(() => {
    // no LTR tab when this fails: the other settings don't depend on it
    http.get<LtrResponse>(`${API_BASE}/ltr`).then(setLtr, () => setLtr(null));
  }, [http]);

  useEffect(() => {
    http
      .get<SettingsResponse>(`${API_BASE}/settings`)
      .then(({ features, general, indices, segments, judge, api_keys: apiKeys }) => {
        setSettings({ features, general, indices, segments, judge });
        setKeys(apiKeys);
      })
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http]);

  const invalid = settings
    ? validateGeneralSettings(settings.general).length +
        validateIndices(settings.indices, settings.judge.enabled).length +
        validateSegmentSettings(settings.segments).length +
        validateJudgeSettings(settings.judge).length >
      0
    : true;

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      await http.put(`${API_BASE}/settings`, { body: JSON.stringify(settings) });
      notifications.toasts.addSuccess('UBI Visualiser settings saved');
      onSaved(settings);
      onClose();
    } catch (e) {
      setError(httpErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <EuiModal onClose={onClose} style={{ width: 720 }} aria-labelledby="ubiVisualiserSettingsTitle">
      <EuiModalHeader>
        <EuiModalHeaderTitle id="ubiVisualiserSettingsTitle">Settings</EuiModalHeaderTitle>
      </EuiModalHeader>
      <EuiModalBody>
        {error && (
          <>
            <EuiCallOut color="danger" title={error} size="s" />
            <EuiSpacer size="m" />
          </>
        )}
        {!settings ? (
          !error && <EuiLoadingSpinner size="l" />
        ) : (
          <EuiTabbedContent
            tabs={[
              {
                id: 'general',
                name: tabName('General', validateGeneralSettings(settings.general)),
                content: (
                  <GeneralTab
                    actions={actions}
                    general={settings.general}
                    set={(general) => setSettings({ ...settings, general })}
                  />
                ),
              },
              {
                id: 'features',
                name: 'Features',
                content: (
                  <FeaturesTab
                    features={settings.features}
                    set={(features) => setSettings({ ...settings, features })}
                  />
                ),
              },
              {
                id: 'indices',
                name: tabName('Indices', validateIndices(settings.indices, settings.judge.enabled)),
                content: (
                  <IndicesTab
                    indices={settings.indices}
                    set={(indices) => setSettings({ ...settings, indices })}
                    judgeOn={settings.judge.enabled}
                  />
                ),
              },
              {
                id: 'segments',
                name: tabName('Query segments', validateSegmentSettings(settings.segments)),
                content: (
                  <SegmentsTab
                    http={http}
                    range={range}
                    segments={settings.segments}
                    set={(segments) => setSettings({ ...settings, segments })}
                  />
                ),
              },
              {
                id: 'judge',
                name: tabName('LLM-as-judge', validateJudgeSettings(settings.judge)),
                content: (
                  <JudgeTab
                    judge={settings.judge}
                    set={(judge) => setSettings({ ...settings, judge })}
                    keys={keys}
                    onKeys={setKeys}
                    http={http}
                  />
                ),
              },
              ...(ltr?.installed
                ? [{ id: 'ltr', name: 'LTR', content: <LtrTab models={ltr.models} /> }]
                : []),
            ]}
          />
        )}
      </EuiModalBody>
      <EuiModalFooter>
        <EuiButtonEmpty
          onClick={() =>
            setSettings({
              features: DEFAULT_FEATURE_SETTINGS,
              general: DEFAULT_GENERAL_SETTINGS,
              indices: DEFAULT_INDICES,
              segments: DEFAULT_SEGMENT_SETTINGS,
              judge: DEFAULT_JUDGE_SETTINGS,
            })
          }
          disabled={!settings}
        >
          Restore defaults
        </EuiButtonEmpty>
        <EuiButtonEmpty onClick={onClose}>Cancel</EuiButtonEmpty>
        <EuiButton fill onClick={save} isLoading={saving} disabled={invalid}>
          Save
        </EuiButton>
      </EuiModalFooter>
    </EuiModal>
  );
}
