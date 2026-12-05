import { existsSync, statSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import type { ManagedItemDefinition, RunIdentity, SupervisionMode } from './schema.ts';
import { isRunIdentity, isSupervisionMode, RUN_IDENTITIES, SUPERVISION_MODES } from './schema.ts';
import { templateKeyFor, type TemplateKey } from './template.ts';

export interface ManagedInput {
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

export interface ManagedValidation {
  readonly errors: readonly string[];
  readonly definition: ManagedItemDefinition | null;
}

export interface ResolvedCommand {
  readonly commandLine: string;
  readonly executablePath: string;
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
  readonly templateKey: TemplateKey | null;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function isAbsoluteWindowsPath(value: string): boolean {
  return /^[A-Za-z]:\\/.test(value) || value.startsWith('\\\\');
}

function quoteArgument(argument: string): string {
  if (argument.length === 0) {
    return '""';
  }
  if (!/[\s"]/.test(argument)) {
    return argument;
  }
  return `"${argument.replace(/"/g, '\\"')}"`;
}

export function formatResolvedCommandLine(executablePath: string, args: readonly string[]): string {
  const executable = /\s/.test(executablePath) ? `"${executablePath}"` : executablePath;
  return [executable, ...args.map(quoteArgument)].join(' ');
}

export function resolveManagedInput(
  raw: unknown,
  existing: readonly ManagedItemDefinition[],
  mode: 'create' | 'update',
): { errors: readonly string[]; input: ManagedInput | null } {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { errors: ['托管条目必须是 JSON 对象'], input: null };
  }
  const record = raw as Record<string, unknown>;
  const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
  if (!ID_PATTERN.test(id)) {
    errors.push('id 必须匹配 [a-z0-9][a-z0-9-]{0,63}');
  }
  const label = typeof record['label'] === 'string' ? record['label'].trim() : '';
  if (label.length === 0) {
    errors.push('label 必须是非空字符串');
  }
  const executablePath = typeof record['executablePath'] === 'string' ? record['executablePath'].trim() : '';
  if (!isAbsoluteWindowsPath(executablePath)) {
    errors.push('executablePath 必须是绝对 Windows 路径；不允许按 shell PATH 查找');
  } else if (!existsSync(executablePath) || statSync(executablePath, { throwIfNoEntry: false })?.isFile() !== true) {
    errors.push(`${executablePath} 处没有可执行文件`);
  }
  const workingDirectory = typeof record['workingDirectory'] === 'string' ? record['workingDirectory'].trim() : '';
  if (!isAbsoluteWindowsPath(workingDirectory)) {
    errors.push('workingDirectory 必须是绝对 Windows 路径');
  } else if (statSync(workingDirectory, { throwIfNoEntry: false })?.isDirectory() !== true) {
    errors.push(`工作目录 ${workingDirectory} 不存在`);
  }
  const argsValue = record['args'] ?? [];
  const args: string[] = [];
  if (!Array.isArray(argsValue)) {
    errors.push('args 必须是字符串数组');
  } else {
    for (let index = 0; index < argsValue.length; index += 1) {
      const entry: unknown = argsValue[index];
      if (typeof entry !== 'string') {
        errors.push(`args[${index}] 必须是字符串`);
        continue;
      }
      args.push(entry);
    }
  }
  const environmentValue = record['environment'] ?? {};
  const environment: Record<string, string> = {};
  if (typeof environmentValue !== 'object' || environmentValue === null || Array.isArray(environmentValue)) {
    errors.push('environment 必须是显式的字符串键值对象；不允许继承控制器的环境变量');
  } else {
    for (const [key, value] of Object.entries(environmentValue)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        errors.push(`environment.${key} 不是合法的变量名`);
        continue;
      }
      if (typeof value !== 'string') {
        errors.push(`environment.${key} 必须是字符串`);
        continue;
      }
      environment[key] = value;
    }
  }
  const projectId = record['projectId'] === undefined || record['projectId'] === null ? null : String(record['projectId']);
  if (record['template'] !== undefined || record['templateKey'] !== undefined) {
    errors.push('模板是派生标签，不接受作为输入；请改为设置 identity 与 supervision');
  }
  if (record['requiresElevation'] !== undefined || record['lowIntegrity'] !== undefined) {
    errors.push('不再接受 requiresElevation 与 lowIntegrity；请把 identity 声明为 ' + RUN_IDENTITIES.join(', ') + ' 之一');
  }
  let identity: RunIdentity = 'restricted';
  if (record['identity'] !== undefined) {
    if (!isRunIdentity(record['identity'])) {
      errors.push(`identity 必须是 ${RUN_IDENTITIES.join(', ')} 之一`);
    } else {
      identity = record['identity'];
    }
  }
  let supervision: SupervisionMode = 'supervised';
  if (record['supervision'] !== undefined) {
    if (!isSupervisionMode(record['supervision'])) {
      errors.push(`supervision 必须是 ${SUPERVISION_MODES.join(', ')} 之一`);
    } else {
      supervision = record['supervision'];
    }
  }
  if (id.length > 0) {
    const clash = existing.find((entry) => entry.id === id);
    if (mode === 'create' && clash !== undefined) {
      errors.push(`标识为 "${id}" 的条目已存在`);
    }
    if (mode === 'update' && clash === undefined) {
      errors.push(`不存在标识为 "${id}" 的托管条目`);
    }
  }
  if (errors.length > 0 || raw === null) {
    return { errors, input: null };
  }
  return {
    errors: [],
    input: {
      id,
      label,
      projectId,
      executablePath,
      args,
      workingDirectory,
      environment,
      startWithController: record['startWithController'] === true,
      identity,
      supervision,
      disabled: record['disabled'] === true,
    },
  };
}

export function definitionFromInput(input: ManagedInput): ManagedItemDefinition {
  return {
    id: input.id,
    label: input.label,
    projectId: input.projectId,
    executablePath: normalize(input.executablePath),
    args: [...input.args],
    workingDirectory: normalize(input.workingDirectory),
    environment: { ...input.environment },
    startWithController: input.startWithController,
    identity: input.identity,
    supervision: input.supervision,
    disabled: input.disabled,
  };
}

export function resolvedCommandFor(definition: ManagedItemDefinition): ResolvedCommand {
  return {
    commandLine: formatResolvedCommandLine(definition.executablePath, definition.args),
    executablePath: definition.executablePath,
    workingDirectory: definition.workingDirectory,
    environment: definition.environment,
    identity: definition.identity,
    supervision: definition.supervision,
    templateKey: templateKeyFor(definition.identity, definition.supervision),
  };
}

export function isAbsoluteWindows(value: string): boolean {
  return isAbsolute(value) && isAbsoluteWindowsPath(value);
}
