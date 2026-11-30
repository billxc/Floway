import { DismissRegular } from '@fluentui/react-icons';
import { useState } from 'react';

import type { Route } from './+types/dashboard-monitor-network';
import { requireDashboardAdmin } from './guards';
import { api, callApi } from '../api/client';
import { NetworkListPanel } from '../components/network/list';
import { useNetworkSubscription, type NetworkFilter } from '../components/network/use-subscription';
import { NetworkWaterfallPanel } from '../components/network/waterfall';
import { DashboardPageHeader } from '../components/ui/dashboard-page-header';
import { PANE_GAP_CLASS } from '../components/ui/layout';
import { OutcomeMessageBar } from '../components/ui/outcome-message-bar';
import { Panel } from '../components/ui/panel';
import { fluentComponents } from '../fluent';
import { useTranslation } from '../i18n/translation';
import { dashboardWorkspaceHandle } from '../lib/dashboard-route-handle';
import { useMediaQuery } from '../lib/use-media-query';
import { useNow } from '../lib/use-now';
import type { NetworkTraceRecord } from '@floway-dev/gateway/browser';

export const handle = dashboardWorkspaceHandle;

const { Button, DrawerBody, DrawerHeader, DrawerHeaderTitle, OverlayDrawer } = fluentComponents;

interface LoaderData {
  records: NetworkTraceRecord[];
  error: string | null;
}

export async function clientLoader(): Promise<LoaderData> {
  await requireDashboardAdmin();
  const res = await callApi(() => api.api.network.traces.$get({ query: { limit: '100' } }));
  if (res.error) {
    return { records: [], error: res.error.message };
  }
  return { records: res.data.records, error: null };
}

export default function DashboardMonitorNetwork({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const narrow = useMediaQuery('(max-width: 1024px)');
  const [filter, setFilter] = useState<NetworkFilter>({ q: '', status: 'all', metric: 'none', minMs: null });
  const [selectedId, setSelectedId] = useState<string | null>(loaderData.records[0]?.id ?? null);
  const [retainedSelected, setRetainedSelected] = useState<NetworkTraceRecord | null>(loaderData.records[0] ?? null);
  const [loaderError, setLoaderError] = useState<string | null>(loaderData.error);

  const [hasInFlight, setHasInFlight] = useState(() => loaderData.records.some(record => record.status === 'in_flight'));
  const nowMs = useNow(hasInFlight ? 500 : 10_000);
  const subscription = useNetworkSubscription(loaderData.records, filter, nowMs);
  if (subscription.hasInFlight !== hasInFlight) {
    setHasInFlight(subscription.hasInFlight);
  }

  const liveSelected = subscription.records.find(record => record.id === selectedId) ?? null;
  if (liveSelected !== null && liveSelected !== retainedSelected) {
    setRetainedSelected(liveSelected);
  }
  const selectedRecord = selectedId === null ? null : liveSelected ?? (retainedSelected?.id === selectedId ? retainedSelected : null);
  const activeError = subscription.error ?? loaderError;

  const dismissError = () => {
    subscription.dismissError();
    setLoaderError(null);
  };

  return (
    <section className="h-full min-h-0 grid grid-rows-[auto_minmax(0,1fr)] gap-[18px] min-w-0">
      <DashboardPageHeader
        description={t('monitoring.network.description')}
        title={t('monitoring.network.title')}
      />
      <div className="min-h-0 flex flex-col gap-3">
        {activeError && (
          <OutcomeMessageBar intent="error" onDismiss={dismissError}>
            {activeError}
          </OutcomeMessageBar>
        )}
        {narrow ? (
          <>
            <Panel className="!block overflow-hidden min-w-0 flex-1" padding="flush">
              <NetworkListPanel
                records={subscription.records}
                selectedId={selectedId}
                filter={filter}
                nowMs={nowMs}
                hasOlder={subscription.hasOlder}
                onSelect={setSelectedId}
                onFilterChange={setFilter}
                onLoadOlder={() => void subscription.loadOlder()}
                onClearHistory={() => void subscription.clearHistory()}
              />
            </Panel>
            <OverlayDrawer
              open={selectedRecord !== null}
              onOpenChange={(_e, data) => { if (!data.open) setSelectedId(null); }}
              position="end"
              size="full"
            >
              <DrawerHeader>
                <DrawerHeaderTitle
                  action={(
                    <Button
                      appearance="subtle"
                      aria-label={t('monitoring.network.actions.close')}
                      icon={<DismissRegular />}
                      onClick={() => setSelectedId(null)}
                    />
                  )}
                >
                  {selectedRecord?.host ?? t('monitoring.network.title')}
                </DrawerHeaderTitle>
              </DrawerHeader>
              <DrawerBody>
                <NetworkWaterfallPanel record={selectedRecord} nowMs={nowMs} />
              </DrawerBody>
            </OverlayDrawer>
          </>
        ) : (
          <div className={`min-h-0 flex-1 grid grid-cols-[minmax(340px,440px)_minmax(0,1fr)] ${PANE_GAP_CLASS}`}>
            <Panel className="!block overflow-hidden min-w-0 h-full" padding="flush">
              <NetworkListPanel
                records={subscription.records}
                selectedId={selectedId}
                filter={filter}
                nowMs={nowMs}
                hasOlder={subscription.hasOlder}
                onSelect={setSelectedId}
                onFilterChange={setFilter}
                onLoadOlder={() => void subscription.loadOlder()}
                onClearHistory={() => void subscription.clearHistory()}
              />
            </Panel>
            <Panel className="!block overflow-hidden min-w-0 h-full" padding="flush">
              <NetworkWaterfallPanel record={selectedRecord} nowMs={nowMs} />
            </Panel>
          </div>
        )}
      </div>
    </section>
  );
}
