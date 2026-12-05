import { useCallback, useMemo, useState } from 'react';
import { ConsoleStore, type ReceiptEntry } from './store';
import { DetailDrawer } from './DetailDrawer';
import { Wizard, type WizardMode } from './Wizard';
import { Sidebar } from './Sidebar';
import { HealthStrip } from './HealthStrip';
import { Receipts } from './Receipts';
import { useHealth } from './hooks';
import { useRoute } from './router';
import { AppContext } from './ui';
import { HostPage, AnomaliesPage } from './pages/StatusPages';
import { PortsPage } from './pages/PortsPage';
import { ManagedPage } from './pages/ManagedPage';
import { SystemPage } from './pages/SystemPage';
import { TasksPage } from './pages/TasksPage';
import { SettingsPage } from './pages/SettingsPage';

export function App({ store, token }: { readonly store: ConsoleStore; readonly token: string | null }): React.JSX.Element {
  const routeState = useRoute();
  const health = useHealth(store);
  const elevated = health?.capabilities.elevated ?? false;
  const [detailId, setDetailId] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ mode: WizardMode; itemId: string | null } | null>(null);

  const addReceipt = useCallback(
    (entry: Omit<ReceiptEntry, 'key'>) => {
      store.addReceipt({ ...entry, key: `${entry.itemId}-${entry.action}-${entry.at}-${Math.random().toString(36).slice(2, 8)}` });
    },
    [store],
  );

  const openDetail = useCallback((itemId: string) => {
    setDetailId(itemId);
  }, []);

  const openWizard = useCallback((mode: WizardMode, itemId: string | null) => {
    setWizard({ mode, itemId });
  }, []);

  const context = useMemo(
    () => ({ store, token, elevated, openDetail, go: routeState.go, openWizard, addReceipt }),
    [store, token, elevated, openDetail, routeState.go, openWizard, addReceipt],
  );

  return (
    <AppContext.Provider value={context}>
      <div className="shell">
        <Sidebar state={routeState} />
        <main className="main">
          <HealthStrip store={store} />
          {routeState.route.key === 'host' ? <HostPage store={store} /> : null}
          {routeState.route.key === 'ports' ? <PortsPage store={store} /> : null}
          {routeState.route.key === 'anomalies' ? <AnomaliesPage store={store} /> : null}
          {routeState.route.key === 'managed' ? <ManagedPage store={store} /> : null}
          {routeState.route.key === 'system' ? <SystemPage store={store} /> : null}
          {routeState.route.key === 'tasks' ? <TasksPage store={store} /> : null}
          {routeState.route.key === 'settings' ? <SettingsPage store={store} /> : null}
        </main>
        {detailId === null ? null : (
          <DetailDrawer store={store} token={token} itemId={detailId} onClose={() => setDetailId(null)} />
        )}
        {wizard === null ? null : (
          <Wizard
            store={store}
            token={token}
            mode={wizard.mode}
            itemId={wizard.itemId}
            onClose={() => setWizard(null)}
            onDone={(result) => {
              addReceipt({
                receipt: null,
                itemId: wizard.itemId ?? 'managed',
                label: '托管定义',
                action: wizard.mode === 'create' ? '新增' : wizard.mode === 'edit' ? '编辑' : '删除',
                accepted: result.accepted,
                detail: result.detail,
                at: Date.now(),
              });
            }}
          />
        )}
        <Receipts store={store} />
      </div>
    </AppContext.Provider>
  );
}
