import { useCallback, useState } from 'react';
import type { ConsoleStore } from './store';

export type SortField = 'name' | 'resource' | 'enabled';
export type SortDirection = 'asc' | 'desc';

export interface SortPreference {
  readonly field: SortField;
  readonly direction: SortDirection;
}

const SORT_STORAGE_KEY = 'sc.sort';
export const DEFAULT_SORT: SortPreference = { field: 'name', direction: 'asc' };

const SORT_FIELDS: readonly { readonly value: SortField; readonly label: string }[] = [
  { value: 'name', label: '名称' },
  { value: 'resource', label: '资源' },
  { value: 'enabled', label: '启用状态' },
];

function isSortField(value: unknown): value is SortField {
  return value === 'name' || value === 'resource' || value === 'enabled';
}

function isSortDirection(value: unknown): value is SortDirection {
  return value === 'asc' || value === 'desc';
}

function persist(preference: SortPreference): void {
  try {
    window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(preference));
  } catch {
    return;
  }
}

function parsePreference(raw: string | null): SortPreference {
  if (raw === null) {
    return DEFAULT_SORT;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === 'object' && value !== null) {
      const record = value as Record<string, unknown>;
      if (isSortField(record['field']) && isSortDirection(record['direction'])) {
        return { field: record['field'], direction: record['direction'] };
      }
    }
  } catch {
    return DEFAULT_SORT;
  }
  return DEFAULT_SORT;
}

function loadPreference(): SortPreference {
  try {
    return parsePreference(window.localStorage.getItem(SORT_STORAGE_KEY));
  } catch {
    return DEFAULT_SORT;
  }
}

export function useSortPreference(): [SortPreference, (next: SortPreference) => void] {
  const [preference, setPreference] = useState<SortPreference>(loadPreference);
  const update = useCallback((next: SortPreference) => {
    setPreference(next);
    persist(next);
  }, []);
  return [preference, update];
}

export function sortDirectionLabel(field: SortField, direction: SortDirection): string {
  if (field === 'name') {
    return direction === 'asc' ? '升序 A→Z' : '降序 Z→A';
  }
  if (field === 'resource') {
    return direction === 'asc' ? '从低到高' : '从高到低';
  }
  return direction === 'asc' ? '启用在前' : '停用在前';
}

interface SortEntry {
  readonly id: string;
  readonly label: string;
  readonly cpu: number;
  readonly memory: number;
  readonly enabled: boolean | null;
}

function compareName(left: SortEntry, right: SortEntry): number {
  return left.label.localeCompare(right.label, 'zh-Hans-CN');
}

function cpuOf(store: ConsoleStore, id: string): number {
  const point = store.getMetric(id)?.latest ?? null;
  if (point === null || point.gap || point.cpuPercent === null) {
    return -1;
  }
  return Math.round(point.cpuPercent);
}

function memoryOf(store: ConsoleStore, id: string): number {
  const point = store.getMetric(id)?.latest ?? null;
  if (point === null || point.gap || point.memoryBytes === null) {
    return -1;
  }
  return point.memoryBytes;
}

function entryOf(store: ConsoleStore, id: string): SortEntry {
  const view = store.getItem(id);
  return {
    id,
    label: view?.snapshot.definition.label ?? '',
    cpu: cpuOf(store, id),
    memory: memoryOf(store, id),
    enabled: view?.snapshot.enabled ?? null,
  };
}

function compareBy(field: SortField, direction: SortDirection): (left: SortEntry, right: SortEntry) => number {
  const sign = direction === 'asc' ? 1 : -1;
  if (field === 'resource') {
    return (left, right) => {
      if (left.cpu !== right.cpu) {
        return (left.cpu - right.cpu) * sign;
      }
      if (left.memory !== right.memory) {
        return (left.memory - right.memory) * sign;
      }
      return compareName(left, right);
    };
  }
  if (field === 'enabled') {
    return (left, right) => {
      if (left.enabled === null || right.enabled === null) {
        if (left.enabled === null && right.enabled === null) {
          return compareName(left, right);
        }
        return left.enabled === null ? 1 : -1;
      }
      if (left.enabled !== right.enabled) {
        return (left.enabled === true ? -1 : 1) * sign;
      }
      return compareName(left, right);
    };
  }
  return (left, right) => compareName(left, right) * sign;
}

export function sortIds(store: ConsoleStore, ids: readonly string[], preference: SortPreference): readonly string[] {
  const entries = ids.map((id) => entryOf(store, id));
  const compare = compareBy(preference.field, preference.direction);
  entries.sort(compare);
  return entries.map((entry) => entry.id);
}

export interface SortControlProps {
  readonly preference: SortPreference;
  readonly onChange: (next: SortPreference) => void;
}

export function SortControl({ preference, onChange }: SortControlProps): React.JSX.Element {
  return (
    <div className="sort-control">
      <select
        className="select"
        aria-label="排序字段"
        value={preference.field}
        onChange={(event) => {
          const field = event.target.value;
          if (isSortField(field)) {
            onChange({ field, direction: preference.direction });
          }
        }}
      >
        {SORT_FIELDS.map((field) => (
          <option key={field.value} value={field.value}>
            {field.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-sm"
        title="切换排序方向"
        onClick={() =>
          onChange({
            field: preference.field,
            direction: preference.direction === 'asc' ? 'desc' : 'asc',
          })
        }
      >
        {sortDirectionLabel(preference.field, preference.direction)}
      </button>
    </div>
  );
}
