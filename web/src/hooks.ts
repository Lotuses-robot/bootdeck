import { useSyncExternalStore } from 'react';
import type { ConsoleStore, ConnectionView, ItemView, MetricView, ReceiptEntry, Summary } from './store';
import type { AnomalyCheck, AnomalyEntry, HealthSnapshot, HostSeriesSnapshot, PortObservation } from './types';

export function useIds(store: ConsoleStore): readonly string[] {
  return useSyncExternalStore(store.subscribeIds, store.getIds, store.getIds);
}

export function useItem(store: ConsoleStore, id: string): ItemView | undefined {
  return useSyncExternalStore(
    (listener) => store.subscribeItem(id, listener),
    () => store.getItem(id),
    () => store.getItem(id),
  );
}

export function useMetric(store: ConsoleStore, id: string): MetricView | undefined {
  return useSyncExternalStore(
    (listener) => store.subscribeMetric(id, listener),
    () => store.getMetric(id),
    () => store.getMetric(id),
  );
}

export function useHealth(store: ConsoleStore): HealthSnapshot | null {
  return useSyncExternalStore(store.subscribeHealth, store.getHealth, store.getHealth);
}

export function usePorts(store: ConsoleStore): readonly PortObservation[] {
  return useSyncExternalStore(store.subscribePorts, store.getPorts, store.getPorts);
}

export function useSummary(store: ConsoleStore): Summary {
  return useSyncExternalStore(store.subscribeSummary, store.getSummary, store.getSummary);
}

export function useHost(store: ConsoleStore): HostSeriesSnapshot {
  return useSyncExternalStore(store.subscribeHost, store.getHost, store.getHost);
}

export function useConnection(store: ConsoleStore): ConnectionView {
  return useSyncExternalStore(store.subscribeConnection, store.getConnection, store.getConnection);
}

export function useReceipts(store: ConsoleStore): readonly ReceiptEntry[] {
  return useSyncExternalStore(store.subscribeReceipts, store.getReceipts, store.getReceipts);
}

export function useRevision(store: ConsoleStore): number {
  return useSyncExternalStore(store.subscribeRevision, store.getRevision, store.getRevision);
}

export function useAnomalies(store: ConsoleStore): readonly AnomalyEntry[] {
  return useSyncExternalStore(store.subscribeAnomalies, store.getAnomalies, store.getAnomalies);
}

export function useChecks(store: ConsoleStore): readonly AnomalyCheck[] {
  return useSyncExternalStore(store.subscribeAnomalies, store.getChecks, store.getChecks);
}

