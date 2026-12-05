import type { LogLevel } from '../util/log.ts';

export const CONFIG_SCHEMA_VERSION = 1;
export const DEFAULT_API_PORT = 17623;
export const DEFAULT_BIND_HOST = '127.0.0.1';

export type RunIdentity = 'user' | 'restricted' | 'low' | 'elevated';
export type SupervisionMode = 'supervised' | 'detached';

export const RUN_IDENTITIES: readonly RunIdentity[] = ['user', 'restricted', 'low', 'elevated'];
export const SUPERVISION_MODES: readonly SupervisionMode[] = ['supervised', 'detached'];

export function isRunIdentity(value: unknown): value is RunIdentity {
  return typeof value === 'string' && (RUN_IDENTITIES as readonly string[]).includes(value);
}

export function isSupervisionMode(value: unknown): value is SupervisionMode {
  return typeof value === 'string' && (SUPERVISION_MODES as readonly string[]).includes(value);
}

export interface ManagedItemDefinition {
  readonly id: string;
  readonly label: string;
  readonly projectId: string | null;
  readonly executablePath: string;
  readonly args: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly startWithController: boolean;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
  readonly disabled: boolean;
}

export interface ProjectDefinition {
  readonly id: string;
  readonly label: string;
  readonly directory: string;
  readonly description: string;
}

export const DEFAULT_DELETE_TIMEOUT_MS = 5000;

export interface SettingsDefinition {
  readonly apiPort: number;
  readonly bindHost: string;
  readonly logLevel: LogLevel;
  readonly fastIntervalIdleMs: number;
  readonly fastIntervalActiveMs: number;
  readonly mediumIntervalMs: number;
  readonly slowIntervalMs: number;
  readonly hostRequestTimeoutMs: number;
  readonly hostRestartBudget: number;
  readonly ringCapacity: number;
  readonly ringDownsampleFactor: number;
  readonly sampleRetentionMs: number;
  readonly outputLineCapacity: number;
  readonly gracefulStopTimeoutMs: number;
}

export interface ControllerConfig {
  readonly schemaVersion: number;
  readonly token: string;
  readonly settings: SettingsDefinition;
  readonly projects: readonly ProjectDefinition[];
  readonly managed: readonly ManagedItemDefinition[];
}

export const DEFAULT_SETTINGS: SettingsDefinition = {
  apiPort: DEFAULT_API_PORT,
  bindHost: DEFAULT_BIND_HOST,
  logLevel: 'info',
  fastIntervalIdleMs: 2000,
  fastIntervalActiveMs: 1000,
  mediumIntervalMs: 10000,
  slowIntervalMs: 300000,
  hostRequestTimeoutMs: 15000,
  hostRestartBudget: 3,
  ringCapacity: 512,
  ringDownsampleFactor: 2,
  sampleRetentionMs: 6 * 60 * 60 * 1000,
  outputLineCapacity: 500,
  gracefulStopTimeoutMs: 8000,
};

export function defaultConfig(token: string): ControllerConfig {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    token,
    settings: DEFAULT_SETTINGS,
    projects: [],
    managed: [],
  };
}
