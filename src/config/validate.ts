import { isJsonObject } from '../util/json.ts';
import { parseLogLevel } from '../util/log.ts';
import {
  CONFIG_SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  isRunIdentity,
  isSupervisionMode,
  RUN_IDENTITIES,
  SUPERVISION_MODES,
  type ControllerConfig,
  type ManagedItemDefinition,
  type ProjectDefinition,
  type RunIdentity,
  type SettingsDefinition,
  type SupervisionMode,
} from './schema.ts';

export interface ValidationResult {
  readonly config: ControllerConfig | null;
  readonly errors: readonly string[];
}

function requireString(value: unknown, path: string, errors: string[]): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    errors.push(`${path} 必须是非空字符串`);
    return null;
  }
  return value;
}

function requireOptionalString(value: unknown, path: string, errors: string[]): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    errors.push(`${path} 若存在则必须是字符串`);
    return undefined;
  }
  return value;
}

function requireBoolean(value: unknown, path: string, fallback: boolean, errors: string[]): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'boolean') {
    errors.push(`${path} 必须是布尔值`);
    return fallback;
  }
  return value;
}

function requireInteger(value: unknown, path: string, errors: string[], min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    errors.push(`${path} 必须是整数`);
    return null;
  }
  if (value < min || value > max) {
    errors.push(`${path} 必须在 ${min} 到 ${max} 之间`);
    return null;
  }
  return value;
}

function validateSettings(value: unknown, errors: string[]): SettingsDefinition | null {
  if (value === undefined) {
    return DEFAULT_SETTINGS;
  }
  if (!isJsonObject(value)) {
    errors.push('settings 必须是对象');
    return null;
  }
  const port = value['apiPort'] === undefined ? DEFAULT_SETTINGS.apiPort : requireInteger(value['apiPort'], 'settings.apiPort', errors, 1, 65535);
  const bindHost = value['bindHost'] === undefined ? DEFAULT_SETTINGS.bindHost : requireString(value['bindHost'], 'settings.bindHost', errors);
  if (bindHost !== null && bindHost !== '127.0.0.1' && bindHost !== '::1' && bindHost !== 'localhost') {
    errors.push('settings.bindHost 必须是回环地址；不支持远程访问');
  }
  const logLevel = typeof value['logLevel'] === 'string' ? parseLogLevel(value['logLevel']) : DEFAULT_SETTINGS.logLevel;
  const fastIdle = value['fastIntervalIdleMs'] === undefined ? DEFAULT_SETTINGS.fastIntervalIdleMs : requireInteger(value['fastIntervalIdleMs'], 'settings.fastIntervalIdleMs', errors, 250, 60000);
  const fastActive = value['fastIntervalActiveMs'] === undefined ? DEFAULT_SETTINGS.fastIntervalActiveMs : requireInteger(value['fastIntervalActiveMs'], 'settings.fastIntervalActiveMs', errors, 250, 60000);
  const medium = value['mediumIntervalMs'] === undefined ? DEFAULT_SETTINGS.mediumIntervalMs : requireInteger(value['mediumIntervalMs'], 'settings.mediumIntervalMs', errors, 1000, 600000);
  const slow = value['slowIntervalMs'] === undefined ? DEFAULT_SETTINGS.slowIntervalMs : requireInteger(value['slowIntervalMs'], 'settings.slowIntervalMs', errors, 60000, 86400000);
  const hostTimeout = value['hostRequestTimeoutMs'] === undefined ? DEFAULT_SETTINGS.hostRequestTimeoutMs : requireInteger(value['hostRequestTimeoutMs'], 'settings.hostRequestTimeoutMs', errors, 1000, 120000);
  const hostBudget = value['hostRestartBudget'] === undefined ? DEFAULT_SETTINGS.hostRestartBudget : requireInteger(value['hostRestartBudget'], 'settings.hostRestartBudget', errors, 0, 10);
  const ringCapacity = value['ringCapacity'] === undefined ? DEFAULT_SETTINGS.ringCapacity : requireInteger(value['ringCapacity'], 'settings.ringCapacity', errors, 16, 8192);
  const ringFactor = value['ringDownsampleFactor'] === undefined ? DEFAULT_SETTINGS.ringDownsampleFactor : requireInteger(value['ringDownsampleFactor'], 'settings.ringDownsampleFactor', errors, 2, 16);
  const retention = value['sampleRetentionMs'] === undefined ? DEFAULT_SETTINGS.sampleRetentionMs : requireInteger(value['sampleRetentionMs'], 'settings.sampleRetentionMs', errors, 60000, 86400000);
  const outputCapacity = value['outputLineCapacity'] === undefined ? DEFAULT_SETTINGS.outputLineCapacity : requireInteger(value['outputLineCapacity'], 'settings.outputLineCapacity', errors, 16, 20000);
  const stopTimeout = value['gracefulStopTimeoutMs'] === undefined ? DEFAULT_SETTINGS.gracefulStopTimeoutMs : requireInteger(value['gracefulStopTimeoutMs'], 'settings.gracefulStopTimeoutMs', errors, 250, 120000);
  if (port === null || bindHost === null || fastIdle === null || fastActive === null || medium === null || slow === null || hostTimeout === null || hostBudget === null || ringCapacity === null || ringFactor === null || retention === null || outputCapacity === null || stopTimeout === null) {
    return null;
  }
  if (fastActive > fastIdle) {
    errors.push('settings.fastIntervalActiveMs 不能大于 settings.fastIntervalIdleMs');
    return null;
  }
  return {
    apiPort: port,
    bindHost,
    logLevel,
    fastIntervalIdleMs: fastIdle,
    fastIntervalActiveMs: fastActive,
    mediumIntervalMs: medium,
    slowIntervalMs: slow,
    hostRequestTimeoutMs: hostTimeout,
    hostRestartBudget: hostBudget,
    ringCapacity,
    ringDownsampleFactor: ringFactor,
    sampleRetentionMs: retention,
    outputLineCapacity: outputCapacity,
    gracefulStopTimeoutMs: stopTimeout,
  };
}

function validateProject(value: unknown, index: number, errors: string[]): ProjectDefinition | null {
  const path = `projects[${index}]`;
  if (!isJsonObject(value)) {
    errors.push(`${path} 必须是对象`);
    return null;
  }
  const id = requireString(value['id'], `${path}.id`, errors);
  const label = requireString(value['label'], `${path}.label`, errors);
  const directory = requireString(value['directory'], `${path}.directory`, errors);
  const description = requireOptionalString(value['description'], `${path}.description`, errors) ?? '';
  if (id === null || label === null || directory === null) {
    return null;
  }
  return { id, label, directory, description };
}

function validateStringArray(value: unknown, path: string, errors: string[]): readonly string[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.push(`${path} 必须是字符串数组`);
    return null;
  }
  const items: string[] = [];
  let failed = false;
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    if (typeof entry !== 'string') {
      errors.push(`${path}[${index}] 必须是字符串`);
      failed = true;
      continue;
    }
    items.push(entry);
  }
  return failed ? null : items;
}

function isAbsoluteWindowsPath(value: string): boolean {
  return /^[A-Za-z]:\\/.test(value) || value.startsWith('\\\\');
}

function validateEnvironment(value: unknown, path: string, errors: string[]): Readonly<Record<string, string>> | null {
  if (value === undefined) {
    return {};
  }
  if (!isJsonObject(value)) {
    errors.push(`${path} 必须是字符串键值对象`);
    return null;
  }
  const result: Record<string, string> = {};
  let failed = false;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      errors.push(`${path}.${key} 必须是字符串`);
      failed = true;
      continue;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      errors.push(`${path}.${key} 不是合法的环境变量名`);
      failed = true;
      continue;
    }
    if (entry.includes('\u0000')) {
      errors.push(`${path}.${key} 不能包含 NUL 字符`);
      failed = true;
      continue;
    }
    result[key] = entry;
  }
  return failed ? null : result;
}

function validateIdentity(value: unknown, path: string, errors: string[]): RunIdentity | null {
  if (value === undefined) {
    return null;
  }
  if (!isRunIdentity(value)) {
    errors.push(`${path} 必须是 ${RUN_IDENTITIES.join(', ')} 之一`);
    return null;
  }
  return value;
}

function validateSupervision(value: unknown, path: string, errors: string[]): SupervisionMode | null {
  if (value === undefined) {
    return null;
  }
  if (!isSupervisionMode(value)) {
    errors.push(`${path} 必须是 ${SUPERVISION_MODES.join(', ')} 之一`);
    return null;
  }
  return value;
}

function legacyIdentity(value: Record<string, unknown>, path: string, errors: string[]): RunIdentity {
  const requiresElevation = requireBoolean(value['requiresElevation'], `${path}.requiresElevation`, false, errors);
  const lowIntegrity = requireBoolean(value['lowIntegrity'], `${path}.lowIntegrity`, false, errors);
  if (requiresElevation && lowIntegrity) {
    errors.push(`${path} 不能把 requiresElevation 与 lowIntegrity 同时映射为同一个运行身份`);
  }
  return requiresElevation ? 'elevated' : lowIntegrity ? 'low' : 'restricted';
}

function validateManaged(value: unknown, index: number, errors: string[]): ManagedItemDefinition | null {
  const path = `managed[${index}]`;
  if (!isJsonObject(value)) {
    errors.push(`${path} 必须是对象`);
    return null;
  }
  const id = requireString(value['id'], `${path}.id`, errors);
  const label = requireString(value['label'], `${path}.label`, errors);
  const executablePath = requireString(value['executablePath'], `${path}.executablePath`, errors);
  if (executablePath !== null && !isAbsoluteWindowsPath(executablePath)) {
    errors.push(`${path}.executablePath 必须是绝对 Windows 路径；不允许按 shell PATH 查找`);
  }
  const args = validateStringArray(value['args'], `${path}.args`, errors);
  const workingDirectory = requireString(value['workingDirectory'], `${path}.workingDirectory`, errors);
  if (workingDirectory !== null && !isAbsoluteWindowsPath(workingDirectory)) {
    errors.push(`${path}.workingDirectory 必须是绝对 Windows 路径`);
  }
  const environment = validateEnvironment(value['environment'], `${path}.environment`, errors);
  const projectId = value['projectId'] === undefined || value['projectId'] === null ? null : requireString(value['projectId'], `${path}.projectId`, errors);
  const declaredIdentity = validateIdentity(value['identity'], `${path}.identity`, errors);
  const identity: RunIdentity =
    declaredIdentity ?? (value['identity'] === undefined ? legacyIdentity(value, path, errors) : 'restricted');
  const supervision: SupervisionMode =
    validateSupervision(value['supervision'], `${path}.supervision`, errors) ?? 'supervised';
  if (id === null || label === null || executablePath === null || workingDirectory === null || args === null || environment === null) {
    return null;
  }
  return {
    id,
    label,
    projectId,
    executablePath,
    args,
    workingDirectory,
    environment,
    startWithController: requireBoolean(value['startWithController'], `${path}.startWithController`, false, errors),
    identity,
    supervision,
    disabled: requireBoolean(value['disabled'], `${path}.disabled`, false, errors),
  };
}

export function validateConfig(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isJsonObject(raw)) {
    return { config: null, errors: ['根值必须是 JSON 对象'] };
  }
  const schemaVersion = raw['schemaVersion'];
  if (schemaVersion !== CONFIG_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须是 ${CONFIG_SCHEMA_VERSION}（当前为 ${JSON.stringify(schemaVersion)}）`);
  }
  const token = requireString(raw['token'], 'token', errors);
  if (token !== null && token.length < 32) {
    errors.push('token 至少 32 个字符；它按安装生成，不允许猜测');
  }
  const settings = validateSettings(raw['settings'], errors);

  const projectsValue = raw['projects'] ?? [];
  const projects: ProjectDefinition[] = [];
  if (!Array.isArray(projectsValue)) {
    errors.push('projects 必须是数组');
  } else {
    const seen = new Set<string>();
    const candidates = projectsValue.map((entry: unknown, index) => validateProject(entry, index, errors));
    const ids = candidates.flatMap((entry) => (entry === null ? [] : [entry.id]));
    for (const id of ids) {
      if (seen.has(id)) {
        errors.push(`projects 中存在重复的 id "${id}"`);
      }
      seen.add(id);
    }
    for (const entry of candidates) {
      if (entry !== null) {
        projects.push(entry);
      }
    }
  }

  const managedValue = raw['managed'] ?? [];
  const managed: ManagedItemDefinition[] = [];
  if (!Array.isArray(managedValue)) {
    errors.push('managed 必须是数组');
  } else {
    const seen = new Set<string>();
    const candidates = managedValue.map((entry: unknown, index) => validateManaged(entry, index, errors));
    const ids = candidates.flatMap((entry) => (entry === null ? [] : [entry.id]));
    for (const id of ids) {
      if (seen.has(id)) {
        errors.push(`managed 中存在重复的 id "${id}"`);
      }
      seen.add(id);
    }
    for (const entry of candidates) {
      if (entry !== null) {
        managed.push(entry);
      }
    }
  }

  if (errors.length > 0 || token === null || settings === null) {
    return { config: null, errors };
  }
  return {
    config: { schemaVersion: CONFIG_SCHEMA_VERSION, token, settings, projects, managed },
    errors: [],
  };
}
