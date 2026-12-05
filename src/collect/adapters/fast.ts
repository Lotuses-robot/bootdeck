import type { JsonObject } from '../../util/json.ts';
import { isJsonObject } from '../../util/json.ts';
import type { FastAdapter, ListenerEntry, RawProcess, SamplingContext } from '../types.ts';
import { readArray, readInteger, readNumber, readString } from '../types.ts';

export function createProcessAdapter(): FastAdapter {
  return {
    id: 'processes',
    tier: 'fast',
    query: () => ({ name: 'processes', params: {} }),
    parse: (data: JsonObject): { processes: readonly RawProcess[] } => {
      const items: RawProcess[] = [];
      for (const entry of readArray(data['processes'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const pid = readInteger(entry['id']);
        const name = readString(entry['name']);
        if (pid === null || name === null) {
          continue;
        }
        items.push({
          pid,
          name,
          cpuSeconds: readNumber(entry['cpu']),
          workingSetBytes: readNumber(entry['workingSet']) ?? 0,
          startedAtTicks: readInteger(entry['startTicks']),
        });
      }
      return { processes: items };
    },
  };
}

export function createListenerAdapter(): FastAdapter {
  return {
    id: 'listeners',
    tier: 'fast',
    query: (context: SamplingContext) => ({ name: 'listeners', params: { ports: [...context.watchedPorts] } }),
    parse: (data: JsonObject): { listeners: readonly ListenerEntry[]; checkedPorts: readonly number[] } => {
      const listeners: ListenerEntry[] = [];
      for (const entry of readArray(data['listeners'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const port = readInteger(entry['port']);
        const address = readString(entry['address']);
        if (port === null || address === null) {
          continue;
        }
        listeners.push({ port, address, protocol: 'tcp' });
      }
      const checkedPorts: number[] = [];
      for (const entry of readArray(data['checkedPorts'])) {
        const port = readInteger(entry);
        if (port !== null) {
          checkedPorts.push(port);
        }
      }
      return { listeners, checkedPorts };
    },
  };
}
