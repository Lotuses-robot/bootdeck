import { useEffect, useState } from 'react';
import { ItemGroup } from './ItemGroup';
import type { RowCommands } from './ItemRow';
import { sortIds, type SortPreference } from './sort';
import type { ConsoleStore } from './store';
import type { ManagedItemSnapshot } from './types';

export interface GroupSpec {
  readonly key: string;
  readonly title: string;
  readonly note: string;
}

export interface GroupedListProps {
  readonly store: ConsoleStore;
  readonly ids: readonly string[];
  readonly commands: RowCommands;
  readonly groupOf: (snapshot: ManagedItemSnapshot) => string;
  readonly groupOrder: readonly GroupSpec[];
  readonly emptyText: string;
  readonly sort: SortPreference;
}

function useLiveOrder(store: ConsoleStore, ids: readonly string[], active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) {
      return;
    }
    const releases: (() => void)[] = [];
    for (const id of ids) {
      releases.push(store.subscribeItem(id, () => setTick((tick) => tick + 1)));
      releases.push(store.subscribeMetric(id, () => setTick((tick) => tick + 1)));
    }
    return () => {
      for (const release of releases) {
        release();
      }
    };
  }, [store, ids, active]);
}

export function GroupedList({
  store,
  ids,
  commands,
  groupOf,
  groupOrder,
  emptyText,
  sort,
}: GroupedListProps): React.JSX.Element {
  useLiveOrder(store, ids, sort.field !== 'name');
  if (ids.length === 0) {
    return <p className="empty">{emptyText}</p>;
  }
  const ordered = sortIds(store, ids, sort);
  const buckets = new Map<string, string[]>();
  for (const id of ordered) {
    const snapshot = store.getItem(id)?.snapshot;
    if (snapshot === undefined) {
      continue;
    }
    const key = groupOf(snapshot);
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, [id]);
    } else {
      bucket.push(id);
    }
  }
  return (
    <div className="list">
      {groupOrder.map((group) => (
        <ItemGroup
          key={group.key}
          store={store}
          title={group.title}
          note={group.note}
          ids={buckets.get(group.key) ?? []}
          commands={commands}
          defaultOpen={group.key !== 'auto-service'}
        />
      ))}
    </div>
  );
}
