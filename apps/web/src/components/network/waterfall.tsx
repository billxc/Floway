import { PHASE_COLORS, PHASE_LABEL_KEYS, phaseDurationMs, traceElapsedMs } from './format';
import { fluentComponents } from '../../fluent';
import { useTranslation } from '../../i18n/translation';
import { formatDuration } from '../../lib/format-duration';
import { formatBytes } from '../../lib/format-number';
import { dateTime } from '../../lib/format-time';
import { useLocale } from '../../lib/use-locale';
import { EmptyState } from '../ui/empty-state';
import { OutcomeMessageBar } from '../ui/outcome-message-bar';
import { PANEL_INSET_CLASS } from '../ui/panel';
import type { NetworkAttemptRecord, NetworkTraceRecord } from '@floway-dev/gateway/browser';

const { Badge, Card, Text, makeStyles, mergeClasses, tokens } = fluentComponents;

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    overflowY: 'auto',
    gap: tokens.spacingVerticalM,
    paddingTop: tokens.spacingVerticalM,
    paddingBottom: tokens.spacingVerticalL,
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
  },
  urlLine: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    wordBreak: 'break-all',
  },
  summaryGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
    gap: tokens.spacingHorizontalS,
  },
  statCard: {
    padding: tokens.spacingHorizontalM,
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  statLabel: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  statSub: {
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: 'tabular-nums',
  },
  statActive: {
    color: tokens.colorStatusSuccessForeground1,
  },
  statStalled: {
    color: tokens.colorPaletteDarkOrangeForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  attemptCard: {
    padding: tokens.spacingHorizontalM,
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
  },
  attemptHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
  },
  attemptMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  waterfall: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
  },
  phaseRow: {
    display: 'grid',
    gridTemplateColumns: '185px 1fr 84px',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
  },
  phaseName: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    minWidth: 0,
  },
  phaseBytes: {
    color: tokens.colorNeutralForeground3,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  dot: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    flexShrink: 0,
  },
  barTrack: {
    position: 'relative',
    height: '16px',
    borderRadius: '3px',
    backgroundColor: tokens.colorNeutralBackground3,
    overflow: 'hidden',
  },
  barFill: {
    position: 'absolute',
    top: '2px',
    bottom: '2px',
    borderRadius: '2px',
    minWidth: '3px',
  },
  durationCell: {
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    fontSize: tokens.fontSizeBase200,
  },
  runningDuration: {
    color: tokens.colorPaletteDarkOrangeForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
});

interface NetworkWaterfallPanelProps {
  record: NetworkTraceRecord | null;
  nowMs: number;
}

const attemptTitle = (attempt: NetworkAttemptRecord, t: (key: string) => string): string => {
  if (attempt.transport === 'direct_connect') return t('monitoring.network.transport.directConnect');
  if (attempt.transport === 'direct_fetch') return t('monitoring.network.transport.directFetch');
  const label = attempt.proxyName ?? attempt.proxyKind ?? 'proxy';
  const suffix = attempt.proxyEndpoint ? ` (${attempt.proxyEndpoint})` : '';
  return `${label}${suffix}`;
};

export const NetworkWaterfallPanel = ({ record, nowMs }: NetworkWaterfallPanelProps) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const locale = useLocale();

  if (!record) {
    return <EmptyState title={t('monitoring.network.selectHint')} />;
  }

  const totalMs = Math.max(1, traceElapsedMs(record, nowMs));
  const statusLabel = t(`monitoring.network.status.${record.status}`);
  const activeAttempt = record.attempts.at(-1) ?? null;
  const downloadedBytes = activeAttempt?.responseBytes ?? 0;
  const uploadedBytes = activeAttempt?.requestBytes ?? null;
  const lastChunkAt = activeAttempt?.lastChunkAt ?? null;
  const chunkIdleMs = record.status === 'in_flight' && lastChunkAt !== null
    ? Math.max(0, nowMs - lastChunkAt)
    : null;
  const isStalledStream = chunkIdleMs !== null && chunkIdleMs >= 5000;
  const activePhaseSpan = record.status === 'in_flight'
    ? activeAttempt?.phases.findLast(span => span.durationMs === null) ?? null
    : null;
  const activePhaseElapsedMs = activePhaseSpan ? phaseDurationMs(activePhaseSpan, record, nowMs) : null;

  return (
    <div className={mergeClasses(styles.root, PANEL_INSET_CLASS)}>
      <div className={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <Badge appearance="filled">{record.method}</Badge>
          <Text size={400} weight="semibold">{record.host}</Text>
          <Badge
            appearance="tint"
            color={
              record.status === 'completed'
                ? 'success'
                : record.status === 'in_flight'
                  ? 'warning'
                  : 'danger'
            }
          >
            {statusLabel}
          </Badge>
          {record.httpStatus !== null && (
            <Badge appearance="outline">HTTP {record.httpStatus}</Badge>
          )}
        </div>
        <Text className={styles.urlLine}>{record.url}</Text>
      </div>

      {record.errorMessage && (
        <OutcomeMessageBar intent="error">{record.errorMessage}</OutcomeMessageBar>
      )}

      <div className={styles.summaryGrid}>
        <Card className={styles.statCard}>
          <span className={styles.statLabel}>{t('monitoring.network.summary.downloaded')}</span>
          <Text size={400} weight="semibold" style={{ fontVariantNumeric: 'tabular-nums' }}>
            ↓ {formatBytes(downloadedBytes, locale)}
          </Text>
          <span className={mergeClasses(
            styles.statSub,
            chunkIdleMs !== null ? (isStalledStream ? styles.statStalled : styles.statActive) : undefined,
          )}
          >
            {record.status === 'in_flight'
              ? chunkIdleMs !== null
                ? isStalledStream
                  ? t('monitoring.network.summary.streamStalled', { duration: formatDuration(chunkIdleMs, locale) })
                  : t('monitoring.network.summary.streamActive', { duration: formatDuration(chunkIdleMs, locale) })
                : record.currentPhase === 'wait_headers' && activePhaseElapsedMs !== null
                  ? t('monitoring.network.summary.waitingFirstByte', { duration: formatDuration(activePhaseElapsedMs, locale) })
                  : record.currentPhase
                    ? t(PHASE_LABEL_KEYS[record.currentPhase])
                    : t('monitoring.network.status.in_flight')
              : uploadedBytes !== null
                ? `↑ ${formatBytes(uploadedBytes, locale)}`
                : t('monitoring.network.summary.attemptsCount', { count: String(record.attempts.length) })}
          </span>
        </Card>
        <Card className={styles.statCard}>
          <span className={styles.statLabel}>{t('monitoring.network.summary.totalTime')}</span>
          <Text size={400} weight="semibold">{formatDuration(traceElapsedMs(record, nowMs), locale)}</Text>
        </Card>
        <Card className={styles.statCard}>
          <span className={styles.statLabel}>{t('monitoring.network.summary.upstream')}</span>
          <Text size={300} weight="semibold">{record.upstreamName ?? t('monitoring.network.summary.unknown')}</Text>
        </Card>
        <Card className={styles.statCard}>
          <span className={styles.statLabel}>{t('monitoring.network.summary.startedAt')}</span>
          <Text size={300}>{dateTime(new Date(record.startedAt).toISOString(), locale)}</Text>
        </Card>
      </div>

      {record.attempts.map(attempt => {
        const attemptDur = attempt.durationMs ?? Math.max(0, traceElapsedMs(record, nowMs) - attempt.startOffsetMs);
        return (
          <Card key={attempt.index} className={styles.attemptCard}>
            <div className={styles.attemptHeader}>
              <Text weight="semibold">
                {t('monitoring.network.attemptHeading', { index: String(attempt.index + 1), transport: attemptTitle(attempt, t) })}
              </Text>
              <div className={styles.attemptMeta}>
                <span>{formatDuration(attemptDur, locale)}</span>
                {attempt.requestBytes !== null && (
                  <span>↑ {formatBytes(attempt.requestBytes, locale)}</span>
                )}
                {attempt.responseBytes !== null && (
                  <span>↓ {formatBytes(attempt.responseBytes, locale)}</span>
                )}
                {attempt.httpStatus !== null && <span>HTTP {attempt.httpStatus}</span>}
              </div>
            </div>

            {attempt.errorMessage && (
              <OutcomeMessageBar intent="error">
                {attempt.errorStage ? `[${attempt.errorStage}] ${attempt.errorMessage}` : attempt.errorMessage}
              </OutcomeMessageBar>
            )}

            <div className={styles.waterfall}>
              {attempt.phases.map((span, idx) => {
                const dur = phaseDurationMs(span, record, nowMs);
                const leftPct = Math.min(100, (span.startOffsetMs / totalMs) * 100);
                const widthPct = Math.max(1, Math.min(100 - leftPct, (dur / totalMs) * 100));
                const running = span.durationMs === null && record.status === 'in_flight';
                const bytesTag = span.phase === 'response_body' && attempt.responseBytes !== null
                  ? `↓ ${formatBytes(attempt.responseBytes, locale)}`
                  : span.phase === 'send_request' && attempt.requestBytes !== null
                    ? `↑ ${formatBytes(attempt.requestBytes, locale)}`
                    : null;
                return (
                  <div key={`${span.phase}-${idx}`} className={styles.phaseRow}>
                    <div className={styles.phaseName}>
                      <span className={styles.dot} style={{ backgroundColor: PHASE_COLORS[span.phase] }} />
                      <Text size={200}>{t(PHASE_LABEL_KEYS[span.phase])}</Text>
                      {bytesTag && <span className={styles.phaseBytes}>{bytesTag}</span>}
                    </div>
                    <div className={styles.barTrack} title={`+${span.startOffsetMs}ms / ${dur}ms`}>
                      <div
                        className={styles.barFill}
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          backgroundColor: PHASE_COLORS[span.phase],
                          opacity: running ? 0.8 : 1,
                        }}
                      />
                    </div>
                    <div className={mergeClasses(styles.durationCell, running && styles.runningDuration)}>
                      {formatDuration(dur, locale)}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}
    </div>
  );
};
