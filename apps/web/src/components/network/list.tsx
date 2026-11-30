import {
  CheckmarkCircleRegular,
  ClockRegular,
  DeleteRegular,
  DismissCircleRegular,
  SearchRegular,
  WarningRegular,
} from '@fluentui/react-icons';
import { useState } from 'react';

import { PHASE_COLORS, PHASE_LABEL_KEYS, phaseDurationMs, traceElapsedMs, traceMetricMs } from './format';
import type { NetworkFilter } from './use-subscription';
import { fluentComponents } from '../../fluent';
import { useTranslation } from '../../i18n/translation';
import { formatDuration } from '../../lib/format-duration';
import { formatBytes } from '../../lib/format-number';
import { dateTime } from '../../lib/format-time';
import { useLocale } from '../../lib/use-locale';
import { EmptyState } from '../ui/empty-state';
import { Dropdown, Input } from '../ui/fluent-form-controls';
import { PANEL_INSET_CLASS } from '../ui/panel';
import type { NetworkDurationMetric, NetworkTraceRecord, NetworkTraceStatus } from '@floway-dev/gateway/browser';

const { Badge, Button, List, ListItem, Option, Text, makeStyles, mergeClasses, tokens } = fluentComponents;

const DEFAULT_THRESHOLD_SECONDS: Record<NetworkDurationMetric, string> = {
  setup: '2',
  tls: '1',
  ttfb: '15',
  total: '30',
};

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
  },
  toolbar: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
    paddingTop: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalS,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  searchRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
  },
  filterRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
  },
  durationRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  metricSelect: {
    flex: 1,
    minWidth: 0,
  },
  thresholdInput: {
    width: '104px',
    flexShrink: 0,
  },
  listScroll: {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    paddingTop: tokens.spacingVerticalXS,
    paddingBottom: tokens.spacingVerticalS,
  },
  rowItem: {
    display: 'block',
    paddingTop: tokens.spacingVerticalS,
    paddingBottom: tokens.spacingVerticalS,
    paddingLeft: tokens.spacingHorizontalM,
    paddingRight: tokens.spacingHorizontalM,
  },
  rowContent: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    width: '100%',
    minWidth: 0,
  },
  rowTop: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
    minWidth: 0,
  },
  hostWrap: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
    minWidth: 0,
    flex: 1,
  },
  ellipsis: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowMeta: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  miniBarTrack: {
    position: 'relative',
    height: '4px',
    borderRadius: '2px',
    backgroundColor: tokens.colorNeutralBackground4,
    overflow: 'hidden',
  },
  miniBarSeg: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    minWidth: '2px',
  },
  loadMore: {
    paddingTop: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalM,
    display: 'flex',
    justifyContent: 'center',
  },
  inFlightText: {
    color: tokens.colorPaletteDarkOrangeForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  errorText: {
    color: tokens.colorStatusDangerForeground1,
  },
  okText: {
    color: tokens.colorStatusSuccessForeground1,
  },
});

interface NetworkListPanelProps {
  records: NetworkTraceRecord[];
  selectedId: string | null;
  filter: NetworkFilter;
  nowMs: number;
  hasOlder: boolean;
  onSelect: (id: string) => void;
  onFilterChange: (next: NetworkFilter) => void;
  onLoadOlder: () => void;
  onClearHistory: () => void;
}

const StatusIcon = ({ status, styles }: { status: NetworkTraceStatus; styles: ReturnType<typeof useStyles> }) => {
  if (status === 'in_flight') return <ClockRegular className={styles.inFlightText} />;
  if (status === 'completed') return <CheckmarkCircleRegular className={styles.okText} />;
  if (status === 'aborted') return <WarningRegular className={styles.inFlightText} />;
  return <DismissCircleRegular className={styles.errorText} />;
};

const parseSecondsToMs = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 1000);
};

export const NetworkListPanel = ({
  records,
  selectedId,
  filter,
  nowMs,
  hasOlder,
  onSelect,
  onFilterChange,
  onLoadOlder,
  onClearHistory,
}: NetworkListPanelProps) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const locale = useLocale();
  const [thresholdText, setThresholdText] = useState('');

  const statusChips: { key: NetworkTraceStatus | 'all'; label: string }[] = [
    { key: 'all', label: t('monitoring.network.filters.all') },
    { key: 'in_flight', label: t('monitoring.network.filters.inFlight') },
    { key: 'failed', label: t('monitoring.network.filters.failed') },
    { key: 'completed', label: t('monitoring.network.filters.completed') },
  ];

  const metricOptions: { key: NetworkDurationMetric | 'none'; label: string }[] = [
    { key: 'none', label: t('monitoring.network.filters.metricNone') },
    { key: 'setup', label: t('monitoring.network.filters.metricSetup') },
    { key: 'tls', label: t('monitoring.network.filters.metricTls') },
    { key: 'ttfb', label: t('monitoring.network.filters.metricTtfb') },
    { key: 'total', label: t('monitoring.network.filters.metricTotal') },
  ];

  const selectedMetricLabel = metricOptions.find(option => option.key === filter.metric)?.label ?? metricOptions[0]!.label;

  const handleMetricChange = (nextKey: NetworkDurationMetric | 'none') => {
    if (nextKey === 'none') {
      setThresholdText('');
      onFilterChange({ ...filter, metric: 'none', minMs: null });
      return;
    }
    const defaultSec = DEFAULT_THRESHOLD_SECONDS[nextKey];
    const nextText = filter.metric === 'none' || !thresholdText.trim() ? defaultSec : thresholdText;
    setThresholdText(nextText);
    onFilterChange({ ...filter, metric: nextKey, minMs: parseSecondsToMs(nextText) });
  };

  const handleThresholdChange = (raw: string) => {
    setThresholdText(raw);
    onFilterChange({ ...filter, minMs: parseSecondsToMs(raw) });
  };

  return (
    <div className={styles.root}>
      <div className={mergeClasses(styles.toolbar, PANEL_INSET_CLASS)}>
        <div className={styles.searchRow}>
          <Input
            className={styles.searchInput}
            contentBefore={<SearchRegular />}
            placeholder={t('monitoring.network.searchPlaceholder')}
            value={filter.q}
            onChange={(_e, data) => onFilterChange({ ...filter, q: data.value })}
          />
          <Button
            appearance="subtle"
            icon={<DeleteRegular />}
            title={t('monitoring.network.actions.clear')}
            onClick={onClearHistory}
          >
            {t('monitoring.network.actions.clear')}
          </Button>
        </div>
        <div className={styles.filterRow}>
          {statusChips.map(chip => (
            <Button
              key={chip.key}
              size="small"
              appearance={filter.status === chip.key ? 'primary' : 'subtle'}
              onClick={() => onFilterChange({ ...filter, status: chip.key })}
            >
              {chip.label}
            </Button>
          ))}
        </div>
        <div className={styles.durationRow}>
          <Dropdown
            aria-label={t('monitoring.network.filters.metricLabel')}
            className={styles.metricSelect}
            selectedOptions={[filter.metric]}
            size="small"
            value={selectedMetricLabel}
            onOptionSelect={(_e, data) => {
              const next = data.optionValue as NetworkDurationMetric | 'none' | undefined;
              if (next) handleMetricChange(next);
            }}
          >
            {metricOptions.map(option => (
              <Option key={option.key} value={option.key}>{option.label}</Option>
            ))}
          </Dropdown>
          {filter.metric !== 'none' && (
            <Input
              aria-label={t('monitoring.network.filters.thresholdLabel')}
              className={styles.thresholdInput}
              contentBefore="≥"
              contentAfter="s"
              inputMode="decimal"
              placeholder="0"
              size="small"
              value={thresholdText}
              onChange={(_e, data) => handleThresholdChange(data.value)}
            />
          )}
        </div>
      </div>

      <div className={styles.listScroll}>
        {records.length === 0 ? (
          <EmptyState title={t('monitoring.network.empty')} />
        ) : (
          <>
            <List
              selectionMode="single"
              selectedItems={selectedId ? [selectedId] : []}
              onSelectionChange={(_e, data) => {
                const next = data.selectedItems[0];
                if (typeof next === 'string') onSelect(next);
              }}
            >
              {records.map(record => {
                const elapsedMs = traceElapsedMs(record, nowMs);
                const totalMs = Math.max(1, elapsedMs);
                const lastAttempt = record.attempts.at(-1);
                const allPhases = record.attempts.flatMap(attempt => attempt.phases);
                const activePhaseLabel = record.currentPhase ? t(PHASE_LABEL_KEYS[record.currentPhase]) : null;
                const chunkIdleMs = record.status === 'in_flight' && lastAttempt?.lastChunkAt
                  ? Math.max(0, nowMs - lastAttempt.lastChunkAt)
                  : null;
                const activePhaseDetail = record.status === 'in_flight' && activePhaseLabel
                  ? record.currentPhase === 'response_body' && lastAttempt?.responseBytes !== null && lastAttempt?.responseBytes !== undefined
                    ? chunkIdleMs !== null && chunkIdleMs >= 5000
                      ? `${activePhaseLabel} · ↓ ${formatBytes(lastAttempt.responseBytes, locale)} · ${t('monitoring.network.summary.streamStalled', { duration: formatDuration(chunkIdleMs, locale) })}`
                      : `${activePhaseLabel} · ↓ ${formatBytes(lastAttempt.responseBytes, locale)}`
                    : activePhaseLabel
                  : null;
                const transportLabel = lastAttempt
                  ? lastAttempt.transport === 'proxy'
                    ? (lastAttempt.proxyName ?? lastAttempt.proxyKind ?? 'proxy')
                    : lastAttempt.transport === 'direct_connect'
                      ? t('monitoring.network.transport.directConnect')
                      : t('monitoring.network.transport.directFetch')
                  : null;
                const filteredMetricLabel = filter.metric !== 'none' && filter.metric !== 'total'
                  ? formatDuration(traceMetricMs(record, filter.metric, nowMs), locale)
                  : null;

                return (
                  <ListItem
                    key={record.id}
                    checkmark={null}
                    className={styles.rowItem}
                    value={record.id}
                  >
                    <div className={styles.rowContent}>
                      <div className={styles.rowTop}>
                        <div className={styles.hostWrap}>
                          <StatusIcon status={record.status} styles={styles} />
                          <Badge appearance="tint" size="small">{record.method}</Badge>
                          <Text weight="semibold" className={styles.ellipsis} title={`${record.host}${record.path}`}>
                            {record.host}
                          </Text>
                        </div>
                        <Text
                          size={200}
                          className={record.status === 'in_flight' ? styles.inFlightText : undefined}
                        >
                          {filteredMetricLabel
                            ? `${filteredMetricLabel} / ${formatDuration(elapsedMs, locale)}`
                            : formatDuration(elapsedMs, locale)}
                        </Text>
                      </div>

                      <div className={styles.rowMeta}>
                        <span className={styles.ellipsis}>
                          {[record.upstreamName, transportLabel, record.httpStatus !== null ? `HTTP ${record.httpStatus}` : null]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        <span>
                          {activePhaseDetail ?? dateTime(new Date(record.startedAt).toISOString(), locale)}
                        </span>
                      </div>

                      <div className={styles.miniBarTrack}>
                        {allPhases.map((span, idx) => {
                          const dur = phaseDurationMs(span, record, nowMs);
                          const leftPct = Math.min(100, (span.startOffsetMs / totalMs) * 100);
                          const widthPct = Math.max(1, Math.min(100 - leftPct, (dur / totalMs) * 100));
                          return (
                            <div
                              key={`${span.phase}-${idx}`}
                              className={styles.miniBarSeg}
                              style={{
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                backgroundColor: PHASE_COLORS[span.phase],
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </ListItem>
                );
              })}
            </List>
            {hasOlder && (
              <div className={styles.loadMore}>
                <Button appearance="subtle" onClick={onLoadOlder}>
                  {t('monitoring.network.actions.loadOlder')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
