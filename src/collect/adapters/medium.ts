import type { JsonObject } from '../../util/json.ts';
import { isJsonObject } from '../../util/json.ts';
import type {
  ApprovedEntry,
  AutostartSnapshot,
  MediumAdapter,
  PortEntry,
  ProcessTreeEntry,
  RunEntry,
  SamplingContext,
  ServiceRecord,
  StartupFolderEntry,
} from '../types.ts';
import { readArray, readBoolean, readInteger, readString } from '../types.ts';

export function createServiceAdapter(): MediumAdapter {
  return {
    id: 'services',
    tier: 'medium',
    query: () => ({ name: 'services', params: {} }),
    parse: (data: JsonObject): { services: readonly ServiceRecord[] } => {
      const items: ServiceRecord[] = [];
      for (const entry of readArray(data['services'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const name = readString(entry['name']);
        if (name === null) {
          continue;
        }
        items.push({
          name,
          displayName: readString(entry['displayName']) ?? name,
          status: readString(entry['status']) ?? 'Unknown',
          startType: readString(entry['startType']) ?? 'Unknown',
          canStop: readBoolean(entry['canStop']),
          imagePath: readString(entry['imagePath']),
          processId: readInteger(entry['processId']),
        });
      }
      return { services: items };
    },
  };
}

export function createProcessTreeAdapter(): MediumAdapter {
  return {
    id: 'processTree',
    tier: 'medium',
    query: () => ({ name: 'processTree', params: {} }),
    parse: (data: JsonObject): { processTree: readonly ProcessTreeEntry[] } => {
      const entries: ProcessTreeEntry[] = [];
      for (const entry of readArray(data['processTree'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const pid = readInteger(entry['id']);
        if (pid === null) {
          continue;
        }
        entries.push({
          pid,
          parentPid: readInteger(entry['parent']),
          startedAtTicks: readInteger(entry['start']),
          imagePath: readString(entry['imagePath']),
          commandLine: readString(entry['commandLine']),
          name: readString(entry['name']),
        });
      }
      return { processTree: entries };
    },
  };
}

export function createPortMapAdapter(): MediumAdapter {
  return {
    id: 'ports',
    tier: 'medium',
    query: () => ({ name: 'ports', params: {} }),
    parse: (data: JsonObject): { ports: readonly PortEntry[] } => {
      const ports: PortEntry[] = [];
      for (const entry of readArray(data['tcpListeners'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const port = readInteger(entry['port']);
        const pid = readInteger(entry['pid']);
        if (port === null || pid === null) {
          continue;
        }
        ports.push({ port, address: readString(entry['address']) ?? '', pid, protocol: 'tcp' });
      }
      for (const entry of readArray(data['udpListeners'])) {
        if (!isJsonObject(entry)) {
          continue;
        }
        const port = readInteger(entry['port']);
        const pid = readInteger(entry['pid']);
        if (port === null || pid === null) {
          continue;
        }
        ports.push({ port, address: readString(entry['address']) ?? '', pid, protocol: 'udp' });
      }
      return { ports };
    },
  };
}

function readRunEntry(entry: unknown): RunEntry | null {
  if (!isJsonObject(entry)) {
    return null;
  }
  const name = readString(entry['name']);
  const value = readString(entry['value']);
  const key = readString(entry['key']);
  const scope = readString(entry['scope']);
  if (name === null || value === null || key === null) {
    return null;
  }
  if (key !== 'Run' && key !== 'RunOnce' && key !== 'Run32' && key !== 'RunOnce32') {
    return null;
  }
  if (scope !== 'current-user' && scope !== 'machine') {
    return null;
  }
  return { name, value, key, scope };
}

function readApprovedEntry(entry: unknown): ApprovedEntry | null {
  if (!isJsonObject(entry)) {
    return null;
  }
  const name = readString(entry['name']);
  const key = readString(entry['key']);
  const scope = readString(entry['scope']);
  if (name === null || key === null) {
    return null;
  }
  if (key !== 'Run' && key !== 'Run32' && key !== 'StartupFolder' && key !== 'StartupFolder32') {
    return null;
  }
  if (scope !== 'current-user' && scope !== 'machine') {
    return null;
  }
  return { name, key, scope, bytes: readString(entry['bytes']) };
}

function readStartupEntry(entry: unknown): StartupFolderEntry | null {
  if (!isJsonObject(entry)) {
    return null;
  }
  const name = readString(entry['name']);
  const path = readString(entry['path']);
  const scope = readString(entry['scope']);
  if (name === null || path === null) {
    return null;
  }
  if (scope !== 'current-user' && scope !== 'machine') {
    return null;
  }
  return {
    name,
    path,
    scope,
    target: readString(entry['target']),
    arguments: readString(entry['arguments']),
    lastWriteUtc: readInteger(entry['lastWriteUtc']) ?? 0,
  };
}

export function createAutostartAdapter(): MediumAdapter {
  return {
    id: 'autostart',
    tier: 'medium',
    query: () => ({ name: 'autostart', params: {} }),
    parse: (data: JsonObject): { autostart: AutostartSnapshot } => {
      const runKeys: RunEntry[] = [];
      for (const entry of readArray(data['runKeys'])) {
        const parsed = readRunEntry(entry);
        if (parsed !== null) {
          runKeys.push(parsed);
        }
      }
      const approved: ApprovedEntry[] = [];
      for (const entry of readArray(data['approved'])) {
        const parsed = readApprovedEntry(entry);
        if (parsed !== null) {
          approved.push(parsed);
        }
      }
      const folderData = data['startupFolders'];
      const entries: StartupFolderEntry[] = [];
      let currentUser = '';
      let common = '';
      if (isJsonObject(folderData)) {
        currentUser = readString(folderData['currentUser']) ?? '';
        common = readString(folderData['common']) ?? '';
        for (const entry of readArray(folderData['entries'])) {
          const parsed = readStartupEntry(entry);
          if (parsed !== null) {
            entries.push(parsed);
          }
        }
      }
      return {
        autostart: {
          runKeys,
          approved,
          startupFolders: { currentUser, common, entries },
        },
      };
    },
  };
}

export type { SamplingContext };
