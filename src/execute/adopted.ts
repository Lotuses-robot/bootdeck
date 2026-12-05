import { existsSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import type { HostClient, HostResponse } from '../host/client.ts';
import type { Logger } from '../util/log.ts';
import type { ManagedItemSnapshot } from '../model/types.ts';
import { adoptedStartSupport } from '../model/launch.ts';
import { Conduit } from './conduit.ts';
import { VerifiedProcessStopper } from './stopGuard.ts';

export interface AdoptedActionResult {
  readonly accepted: boolean;
  readonly code: string | null;
  readonly detail: string;
  readonly pids: readonly number[];
}

export interface AdoptedProcessOptions {
  readonly host: HostClient;
  readonly logger: Logger;
  readonly conduitScriptPath: string;
  readonly startTimeoutMs: number;
  readonly baseEnvironment: Readonly<Record<string, string>>;
}

interface LaunchSpec {
  readonly application: string;
  readonly arguments: readonly string[];
  readonly workingDirectory: string;
}

type LaunchDecision =
  | { readonly ok: true; readonly spec: LaunchSpec }
  | { readonly ok: false; readonly code: string; readonly detail: string };

function failure(code: string, detail: string): AdoptedActionResult {
  return { accepted: false, code, detail, pids: [] };
}

function splitArguments(text: string): string[] {
  const args: string[] = [];
  let current = '';
  let quoted = false;
  for (const character of text) {
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(character)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += character;
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

function argumentsAfter(command: string, executablePath: string): string[] {
  const trimmed = command.trim();
  const lower = trimmed.toLowerCase();
  const executableLower = executablePath.toLowerCase();
  let rest = '';
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    rest = end >= 0 ? trimmed.slice(end + 1) : '';
  } else if (lower.startsWith(executableLower)) {
    rest = trimmed.slice(executablePath.length);
  } else if (lower.startsWith(`"${executableLower}"`)) {
    rest = trimmed.slice(executablePath.length + 2);
  } else {
    const space = trimmed.indexOf(' ');
    rest = space >= 0 ? trimmed.slice(space + 1) : '';
  }
  return splitArguments(rest.trim());
}

function launchDecision(item: ManagedItemSnapshot): LaunchDecision {
  const command = item.definition.command;
  const executablePath = item.definition.executablePath;
  const support = adoptedStartSupport(executablePath, item.definition.executableResolved);
  if (!support.supported || executablePath === null || command === null || command.trim().length === 0) {
    return { ok: false, code: 'capability_denied', detail: support.reason ?? '没有可启动的命令' };
  }
  const workingDirectory = dirname(executablePath);
  if (!existsSync(workingDirectory) || statSync(workingDirectory, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { ok: false, code: 'working_directory_missing', detail: `工作目录 ${workingDirectory} 不存在` };
  }
  const extension = extname(executablePath).toLowerCase();
  if (extension === '.bat' || extension === '.cmd') {
    const comspec = process.env['ComSpec'] ?? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe');
    if (!existsSync(comspec)) {
      return { ok: false, code: 'launch_failed', detail: '找不到 cmd.exe，无法启动批处理命令' };
    }
    return { ok: true, spec: { application: comspec, arguments: ['/d', '/s', '/c', command], workingDirectory } };
  }
  return { ok: true, spec: { application: executablePath, arguments: argumentsAfter(command, executablePath), workingDirectory } };
}

export class AdoptedProcessControl {
  private readonly options: AdoptedProcessOptions;
  private readonly stopper: VerifiedProcessStopper;

  constructor(options: AdoptedProcessOptions) {
    this.options = options;
    this.stopper = new VerifiedProcessStopper({ host: options.host, logger: options.logger });
  }

  async start(item: ManagedItemSnapshot): Promise<AdoptedActionResult> {
    if (item.source === 'logon-task') {
      return this.startTask(item);
    }
    const decision = launchDecision(item);
    if (!decision.ok) {
      return failure(decision.code, decision.detail);
    }
    const jobId = `adopted-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const conduit = new Conduit(jobId, {
      pwshPath: this.options.host.pwshPath,
      scriptPath: this.options.conduitScriptPath,
      logger: this.options.logger,
      startTimeoutMs: this.options.startTimeoutMs,
      handlers: { onLines: () => {}, onExit: () => {} },
    });
    try {
      const started = await conduit.start({
        jobId,
        application: decision.spec.application,
        arguments: decision.spec.arguments,
        workingDirectory: decision.spec.workingDirectory,
        environment: this.options.baseEnvironment,
        identity: 'restricted',
        detached: true,
      });
      if (!started.ok) {
        return failure('launch_failed', `${started.failure.step}: ${started.failure.message}`);
      }
      return {
        accepted: true,
        code: null,
        detail: `${item.definition.label} 已启动（pid ${started.identity.pid}）`,
        pids: [started.identity.pid],
      };
    } finally {
      await conduit.dispose();
    }
  }

  private async startTask(item: ManagedItemSnapshot): Promise<AdoptedActionResult> {
    const target = item.autostartTarget;
    if (target === null || target.keyKind !== 'ScheduledTask' || target.taskPath === null) {
      return failure('capability_denied', '计划任务缺少任务路径，无法从控制器启动');
    }
    let response: HostResponse<{ task?: { state?: string } }>;
    try {
      response = await this.options.host.request<{ task?: { state?: string } }>({
        tier: 'adopt',
        queries: ['startScheduledTask'],
        params: { taskPath: target.taskPath, taskName: target.entryName },
      });
    } catch (error) {
      return failure('host_unavailable', error instanceof Error ? error.message : String(error));
    }
    if (!response.ok) {
      const first = response.errors?.[0];
      return failure(first?.code ?? 'start_failed', first?.message ?? '启动计划任务失败');
    }
    const task = response.data.task;
    return {
      accepted: true,
      code: null,
      detail: `${item.definition.label} 已启动；任务状态 ${task?.state ?? 'unknown'}`,
      pids: [],
    };
  }

  async stop(item: ManagedItemSnapshot): Promise<AdoptedActionResult> {
    const result = await this.stopper.stop(item.processes, item.definition.label);
    return { accepted: result.ok, code: result.code, detail: result.detail, pids: result.pids };
  }
}
