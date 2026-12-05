import type { JsonObject } from '../util/json.ts';

export type SamplingTier = 'fast' | 'medium' | 'slow';

export interface RawProcess {
  readonly pid: number;
  readonly name: string;
  readonly cpuSeconds: number | null;
  readonly workingSetBytes: number;
  readonly startedAtTicks: number | null;
}

export interface ListenerEntry {
  readonly port: number;
  readonly address: string;
  readonly protocol: 'tcp';
}

export interface ServiceRecord {
  readonly name: string;
  readonly displayName: string;
  readonly status: string;
  readonly startType: string;
  readonly canStop: boolean;
  readonly imagePath: string | null;
  readonly processId: number | null;
}

export interface PortEntry {
  readonly port: number;
  readonly address: string;
  readonly pid: number;
  readonly protocol: 'tcp' | 'udp';
}

export interface ProcessTreeEntry {
  readonly pid: number;
  readonly parentPid: number | null;
  readonly startedAtTicks: number | null;
  readonly imagePath: string | null;
  readonly commandLine: string | null;
  readonly name: string | null;
}

export interface RunEntry {
  readonly name: string;
  readonly value: string;
  readonly key: 'Run' | 'RunOnce' | 'Run32' | 'RunOnce32';
  readonly scope: 'current-user' | 'machine';
}

export interface ApprovedEntry {
  readonly name: string;
  readonly bytes: string | null;
  readonly key: 'Run' | 'Run32' | 'StartupFolder' | 'StartupFolder32';
  readonly scope: 'current-user' | 'machine';
}

export interface StartupFolderEntry {
  readonly name: string;
  readonly path: string;
  readonly scope: 'current-user' | 'machine';
  readonly target: string | null;
  readonly arguments: string | null;
  readonly lastWriteUtc: number;
}

export interface AutostartSnapshot {
  readonly runKeys: readonly RunEntry[];
  readonly approved: readonly ApprovedEntry[];
  readonly startupFolders: {
    readonly currentUser: string;
    readonly common: string;
    readonly entries: readonly StartupFolderEntry[];
  };
}

export interface ScheduledTaskRecord {
  readonly taskName: string;
  readonly taskPath: string;
  readonly state: string;
  readonly enabled: boolean;
  readonly logonTrigger: boolean;
  readonly bootTrigger: boolean;
  readonly execute: string | null;
  readonly arguments: string | null;
  readonly workingDirectory: string | null;
  readonly author: string;
  readonly description: string | null;
}

export interface FastSample {
  readonly at: number;
  readonly processes: readonly RawProcess[];
  readonly listeners: readonly ListenerEntry[];
  readonly checkedPorts: readonly number[];
}

export interface MediumSample {
  readonly at: number;
  readonly services: readonly ServiceRecord[];
  readonly ports: readonly PortEntry[];
  readonly autostart: AutostartSnapshot;
  readonly processTree: readonly ProcessTreeEntry[];
}

export interface SlowSample {
  readonly at: number;
  readonly tasks: readonly ScheduledTaskRecord[];
}

export interface AdapterQuery {
  readonly name: string;
  readonly params: Record<string, unknown>;
}

export interface FastAdapter {
  readonly id: string;
  readonly tier: 'fast';
  query(context: SamplingContext): AdapterQuery;
  parse(data: JsonObject): Partial<FastSample>;
}

export interface MediumAdapter {
  readonly id: string;
  readonly tier: 'medium';
  query(context: SamplingContext): AdapterQuery;
  parse(data: JsonObject): Partial<MediumSample>;
}

export interface SlowAdapter {
  readonly id: string;
  readonly tier: 'slow';
  query(context: SamplingContext): AdapterQuery;
  parse(data: JsonObject): Partial<SlowSample>;
}

export type Adapter = FastAdapter | MediumAdapter | SlowAdapter;

export interface SamplingContext {
  readonly watchedPorts: readonly number[];
}

export function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
}

export function readInteger(value: unknown): number | null {
  const numeric = readNumber(value);
  if (numeric === null) {
    return null;
  }
  return Math.trunc(numeric);
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function readBoolean(value: unknown): boolean {
  return value === true;
}

export function readArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
