import { existsSync, statSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import type { HostClient } from '../host/client.ts';
import type { ManagedItemDefinition, RunIdentity, SupervisionMode } from '../config/schema.ts';
import { templateKeyFor, type TemplateKey } from '../config/template.ts';
import type { Logger } from '../util/log.ts';
import type { OutputRingRegistry } from '../model/output.ts';
import type { ProcessIdentity, ProcessObservation, ServiceEvent, ServiceExitState, SupervisedServiceState } from '../model/types.ts';
import { Conduit, type ConduitStartResult } from './conduit.ts';
import { fileTimeToTicks, VerifiedProcessStopper, type StoppableProcess } from './stopGuard.ts';
import { declaredScriptPath } from '../model/attribution.ts';

export interface ManagedLaunchSpec {
  readonly id: string;
  readonly application: string;
  readonly arguments: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
}

export interface CommandPresentation {
  readonly id: string;
  readonly commandLine: string;
  readonly executablePath: string;
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
  readonly templateKey: TemplateKey | null;
}

export type StartFailureCode =
  | 'not_found'
  | 'already_running'
  | 'executable_missing'
  | 'working_directory_missing'
  | 'launch_failed'
  | 'identity_failed'
  | 'job_unavailable'
  | 'preflight_failed';

export interface StartFailure {
  readonly ok: false;
  readonly code: StartFailureCode;
  readonly step: string;
  readonly detail: string;
  readonly pids?: readonly number[];
}

export interface StartSuccess {
  readonly ok: true;
  readonly identity: ProcessIdentity;
  readonly identityMode: RunIdentity;
  readonly supervision: SupervisionMode;
}

export type StartResult = StartSuccess | StartFailure;

export type StopOutcome = 'exited' | 'failed';

export interface StopResult {
  readonly ok: boolean;
  readonly code?: 'not_found' | 'not_running' | 'verification_failed';
  readonly detail: string;
  readonly exitCode: number | null;
  readonly forced: boolean;
}

export interface ManagementResult {
  readonly id: string;
  readonly action: 'start' | 'stop' | 'restart' | 'delete';
  readonly accepted: boolean;
  readonly code: string | null;
  readonly detail: string;
  readonly identity: ProcessIdentity | null;
  readonly exitCode: number | null;
  readonly pids: readonly number[];
}

export interface SupervisedRecord {
  readonly id: string;
  readonly label: string;
  readonly state: SupervisedServiceState;
  readonly lastOutput: readonly string[];
}

interface RunningChild {
  readonly id: string;
  readonly label: string;
  readonly identity: ProcessIdentity;
  readonly creationTime: string;
  readonly identityMode: RunIdentity;
  readonly conduit: Conduit;
  readonly startedAt: number;
  readonly killHandle: number;
  stopping: boolean;
}

interface DetachedChild {
  readonly identity: ProcessIdentity;
  readonly creationTime: string;
  readonly startedAt: number;
}

export interface ManagedSupervisorOptions {
  readonly host: HostClient;
  readonly rings: OutputRingRegistry;
  readonly logger: Logger;
  readonly conduitScriptPath: string;
  readonly startTimeoutMs: number;
  readonly gracefulStopMs: number;
  readonly forceStopMs: number;
  readonly lastLines: number;
  readonly baseEnvironment: Readonly<Record<string, string>>;
  readonly findInstances: (spec: ManagedLaunchSpec) => Promise<readonly number[]>;
  readonly detachedProcesses: (definitionId: string) => readonly ProcessObservation[];
  readonly supervisionOf: (definitionId: string) => SupervisionMode | null;
  readonly onEvent: (event: ServiceEvent) => void;
  readonly onChanged: (id: string) => void;
}

const BASE_ENVIRONMENT_NAMES = [
  'SystemRoot',
  'windir',
  'SystemDrive',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ComSpec',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
] as const;

export function baseEnvironmentFrom(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const name of BASE_ENVIRONMENT_NAMES) {
    const value = lookupEnvironmentValue(source, name);
    if (value !== undefined && value.length > 0) {
      base[name] = value;
    }
  }
  return base;
}

export function mergeChildEnvironment(
  base: Readonly<Record<string, string>>,
  explicit: Readonly<Record<string, string>>,
): Record<string, string> {
  const merged = new Map<string, { name: string; value: string }>();
  for (const [name, value] of Object.entries(base)) {
    merged.set(name.toLowerCase(), { name, value });
  }
  for (const [name, value] of Object.entries(explicit)) {
    merged.set(name.toLowerCase(), { name, value });
  }
  const result: Record<string, string> = {};
  for (const entry of merged.values()) {
    result[entry.name] = entry.value;
  }
  return result;
}

function lookupEnvironmentValue(
  source: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  if (source[name] !== undefined) {
    return source[name];
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(source)) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

export function launchTargetFor(definition: ManagedItemDefinition): ManagedLaunchSpec {
  return {
    id: definition.id,
    application: definition.executablePath,
    arguments: definition.args,
    workingDirectory: definition.workingDirectory,
    environment: definition.environment,
    identity: definition.identity,
    supervision: definition.supervision,
  };
}

export function formatCommandLine(executablePath: string, args: readonly string[]): string {
  const quotedExecutable = /\s/.test(executablePath) ? `"${executablePath}"` : executablePath;
  const quotedArgs = args.map((argument) => (argument.length === 0 ? '""' : /[\s"]/.test(argument) ? `"${argument.replace(/"/g, '\\"')}"` : argument));
  return [quotedExecutable, ...quotedArgs].join(' ');
}

export function commandFingerprintOf(executablePath: string, args: readonly string[]): string {
  return `${normalize(executablePath).toLowerCase()}\u0000${args.join('\u0000')}`;
}

export function describeLaunch(spec: ManagedLaunchSpec): CommandPresentation {
  return {
    id: spec.id,
    commandLine: formatCommandLine(spec.application, spec.arguments),
    executablePath: spec.application,
    workingDirectory: spec.workingDirectory,
    environment: spec.environment,
    identity: spec.identity,
    supervision: spec.supervision,
    templateKey: templateKeyFor(spec.identity, spec.supervision),
  };
}

function instanceStartKey(spec: ManagedLaunchSpec): string {
  const scriptPath = declaredScriptPath(spec.application, spec.arguments);
  return scriptPath === null ? `image:${normalize(spec.application).toLowerCase()}` : `script:${scriptPath}`;
}

export class ManagedSupervisor {
  private readonly options: ManagedSupervisorOptions;
  private readonly running = new Map<string, RunningChild>();
  private readonly detached = new Map<string, DetachedChild>();
  private readonly startingKeys = new Set<string>();
  private readonly states = new Map<string, SupervisedServiceState>();
  private readonly identities = new Map<string, ProcessIdentity>();
  private readonly stopper: VerifiedProcessStopper;
  private shuttingDown = false;

  constructor(options: ManagedSupervisorOptions) {
    this.options = options;
    this.stopper = new VerifiedProcessStopper({ host: options.host, logger: options.logger });
  }

  stateFor(id: string): SupervisedServiceState {
    return this.states.get(id) ?? { phase: 'idle', identity: null, exit: null, reason: null, pid: null, endedBy: null };
  }

  identityFor(id: string): ProcessIdentity | null {
    return this.identities.get(id) ?? null;
  }

  isRunning(id: string): boolean {
    return this.running.has(id) || this.detached.has(id);
  }

  runningIds(): readonly string[] {
    return [...this.running.keys()];
  }

  validateSpec(spec: ManagedLaunchSpec): StartFailure | null {
    if (!isAbsolute(spec.application) || !/^[A-Za-z]:\\/.test(spec.application)) {
      return { ok: false, code: 'executable_missing', step: 'resolve-executable', detail: `可执行文件路径 ${spec.application} 不是绝对 Windows 路径` };
    }
    if (!existsSync(spec.application) || statSync(spec.application).isFile() !== true) {
      return { ok: false, code: 'executable_missing', step: 'resolve-executable', detail: `${spec.application} 处没有可执行文件` };
    }
    if (!isAbsolute(spec.workingDirectory) || statSync(spec.workingDirectory, { throwIfNoEntry: false })?.isDirectory() !== true) {
      return { ok: false, code: 'working_directory_missing', step: 'resolve-working-directory', detail: `工作目录 ${spec.workingDirectory} 不是绝对路径下已存在的目录` };
    }
    return null;
  }

  async start(spec: ManagedLaunchSpec): Promise<StartResult> {
    const key = instanceStartKey(spec);
    if (this.startingKeys.has(key)) {
      return {
        ok: false,
        code: 'already_running',
        step: 'preflight',
        detail: '同一实例的另一次托管启动正在进行中',
      };
    }
    this.startingKeys.add(key);
    try {
      return await this.startUnlocked(spec);
    } finally {
      this.startingKeys.delete(key);
    }
  }

  private async startUnlocked(spec: ManagedLaunchSpec): Promise<StartResult> {
    if (this.shuttingDown) {
      return { ok: false, code: 'launch_failed', step: 'controller-shutdown', detail: '控制器正在关闭，不再启动服务' };
    }
    if (spec.supervision === 'supervised' && this.running.has(spec.id)) {
      return { ok: false, code: 'already_running', step: 'precondition', detail: `${spec.id} 已有受监督的子进程` };
    }
    if (spec.supervision === 'detached') {
      const tracked = this.detached.get(spec.id);
      if (tracked !== undefined) {
        const confirmed = await this.options.host.confirmIdentity(tracked.identity.pid, tracked.creationTime);
        if (confirmed.matches) {
          return {
            ok: false,
            code: 'already_running',
            step: 'preflight',
            detail: `${spec.id} 已有独立监管的实例在运行（pid ${tracked.identity.pid}）`,
            pids: [tracked.identity.pid],
          };
        }
        this.detached.delete(spec.id);
      }
    }
    const invalid = this.validateSpec(spec);
    if (invalid !== null) {
      this.setState(spec.id, {
        phase: 'failed',
        identity: null,
        exit: null,
        reason: `${invalid.step}: ${invalid.detail}`,
        pid: null,
        endedBy: null,
      });
      this.options.onEvent({
        id: spec.id,
        label: spec.id,
        kind: 'failed',
        at: Date.now(),
        exitCode: null,
        lastLines: [],
        detail: `${invalid.step}: ${invalid.detail}`,
      });
      return invalid;
    }
    let instances: readonly number[];
    try {
      instances = await this.options.findInstances(spec);
    } catch (error) {
      return {
        ok: false,
        code: 'preflight_failed',
        step: 'preflight',
        detail: `已有实例检查失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (instances.length > 0) {
      return {
        ok: false,
        code: 'already_running',
        step: 'preflight',
        detail: `${spec.id} 已有实例在运行（pid ${instances.join(', ')}）；再启动一个会让程序重复运行`,
        pids: instances,
      };
    }

    this.setState(spec.id, {
      phase: 'starting',
      identity: null,
      exit: null,
      reason: null,
      pid: null,
      endedBy: null,
    });

    const ring = spec.supervision === 'supervised' ? this.options.rings.ring(spec.id) : null;
    const conduit = new Conduit(spec.id, {
      pwshPath: this.pwshPath(),
      scriptPath: this.options.conduitScriptPath,
      logger: this.options.logger,
      startTimeoutMs: this.options.startTimeoutMs,
      handlers: {
        onLines: (stream, lines) => {
          ring?.append(stream, lines, Date.now());
          this.options.onChanged(spec.id);
        },
        onExit: (code) => {
          if (ring !== null) {
            this.handleExit(spec.id, code);
          }
        },
      },
    });

    const started = await conduit.start({
      jobId: spec.id,
      application: spec.application,
      arguments: spec.arguments,
      workingDirectory: spec.workingDirectory,
      environment: mergeChildEnvironment(this.options.baseEnvironment, spec.environment),
      identity: spec.identity,
      detached: spec.supervision === 'detached',
    });

    if (!started.ok) {
      const failure = started as Extract<ConduitStartResult, { ok: false }>;
      await conduit.dispose();
      const detail = `${failure.failure.step}: ${failure.failure.message}`;
      this.setState(spec.id, {
        phase: 'failed',
        identity: null,
        exit: null,
        reason: detail,
        pid: null,
        endedBy: null,
      });
      this.options.onEvent({
        id: spec.id,
        label: spec.id,
        kind: 'failed',
        at: Date.now(),
        exitCode: null,
        lastLines: ring?.tail(this.options.lastLines) ?? [],
        detail,
      });
      this.options.onChanged(spec.id);
      const identityFailure =
        failure.failure.step === 'user-token-unavailable' || failure.failure.message.includes('user-token-unavailable');
      return {
        ok: false,
        code: identityFailure ? 'identity_failed' : 'launch_failed',
        step: failure.failure.step,
        detail: failure.failure.message,
      };
    }

    const creationTimeText = started.identity.creationTime;
    const creationTime = fileTimeToTicks(creationTimeText);
    const identity: ProcessIdentity = {
      pid: started.identity.pid,
      startedAtTicks: creationTime ?? 0,
      commandFingerprint: commandFingerprintOf(spec.application, spec.arguments),
    };

    if (spec.supervision === 'detached') {
      await conduit.dispose();
      this.detached.set(spec.id, { identity, creationTime: creationTimeText, startedAt: Date.now() });
      this.identities.set(spec.id, identity);
      this.setState(spec.id, {
        phase: 'running',
        identity,
        exit: null,
        reason: null,
        pid: identity.pid,
        endedBy: null,
      });
      this.options.onEvent({
        id: spec.id,
        label: spec.id,
        kind: 'started',
        at: Date.now(),
        exitCode: null,
        lastLines: [],
        detail: `已启动进程 ${identity.pid}，运行身份 ${spec.identity}、监管 ${spec.supervision}`,
      });
      this.options.onChanged(spec.id);
      return { ok: true, identity, identityMode: spec.identity, supervision: spec.supervision };
    }

    let killHandle = 0;
    try {
      killHandle = await this.options.host.openTerminateHandle(started.identity.pid);
    } catch (error) {
      killHandle = 0;
      this.options.logger.warn('Could not pre-open a terminate handle for the managed child', {
        id: spec.id,
        pid: started.identity.pid,
        message: error instanceof Error ? error.message : String(error),
      });
    }

    const child: RunningChild = {
      id: spec.id,
      label: spec.id,
      identity,
      creationTime: creationTimeText,
      identityMode: spec.identity,
      conduit,
      startedAt: Date.now(),
      killHandle,
      stopping: false,
    };
    this.running.set(spec.id, child);
    this.identities.set(spec.id, identity);
    this.setState(spec.id, {
      phase: 'running',
      identity,
      exit: null,
      reason: null,
      pid: identity.pid,
      endedBy: null,
    });
    this.options.onEvent({
      id: spec.id,
      label: spec.id,
      kind: 'started',
      at: Date.now(),
      exitCode: null,
      lastLines: [],
      detail: `已启动进程 ${identity.pid}，运行身份 ${spec.identity}、监管 ${spec.supervision}`,
    });
    this.options.onChanged(spec.id);
    if (child.conduit.hasExited || child.conduit.finalExitCode !== null) {
      const exitCode = child.conduit.finalExitCode;
      this.handleExit(spec.id, exitCode);
      await conduit.dispose();
      return {
        ok: false,
        code: 'launch_failed',
        step: 'child-exited',
        detail: exitCode === null ? '子进程在纳入监管之前就已退出' : `子进程退出，退出码 ${exitCode}`,
      };
    }
    return { ok: true, identity, identityMode: spec.identity, supervision: spec.supervision };
  }

  async stop(id: string): Promise<StopResult> {
    const supervised = this.running.get(id);
    if (supervised !== undefined) {
      return this.stopSupervised(id, supervised);
    }
    if (this.options.supervisionOf(id) === 'detached') {
      return this.stopDetached(id);
    }
    return {
      ok: false,
      code: 'not_running',
      detail: `${id} 没有可停止的受监督子进程`,
      exitCode: null,
      forced: false,
    };
  }

  private async stopSupervised(id: string, child: RunningChild): Promise<StopResult> {
    child.stopping = true;
    this.setState(id, {
      phase: 'stopping',
      identity: child.identity,
      exit: this.stateFor(id).exit,
      reason: null,
      pid: child.identity.pid,
      endedBy: null,
    });

    const confirmed = await this.options.host.confirmIdentity(child.identity.pid, child.creationTime);
    if (!confirmed.matches) {
      this.running.delete(id);
      this.setState(id, {
        phase: 'idle',
        identity: null,
        exit: { code: null, at: Date.now(), lastLines: [] },
        reason: `记录的子进程已消失：${confirmed.detail}；未终止任何进程`,
        pid: null,
        endedBy: null,
      });
      await child.conduit.dispose();
      return { ok: false, code: 'verification_failed', detail: confirmed.detail, exitCode: null, forced: false };
    }

    await child.conduit.requestStop();
    let exited = await child.conduit.waitForExit(this.options.gracefulStopMs);
    let forced = false;
    if (!exited) {
      forced = true;
      try {
        await this.options.host.terminateProcessHandle(child.killHandle);
      } catch (error) {
        this.options.logger.warn('Force-terminating the child through the host failed', {
          id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      exited = await child.conduit.waitForExit(this.options.forceStopMs);
    }
    if (!exited) {
      forced = true;
      await child.conduit.terminate(this.options.forceStopMs);
      exited = await child.conduit.waitForExit(this.options.forceStopMs);
    }
    if (!exited) {
      this.setState(id, {
        phase: 'failed',
        identity: child.identity,
        exit: this.stateFor(id).exit,
        reason: '请求终止后子进程仍未退出',
        pid: child.identity.pid,
        endedBy: null,
      });
      return { ok: false, code: 'verification_failed', detail: `${id} 的子进程仍在运行`, exitCode: null, forced };
    }
    const exitCode = child.conduit.finalExitCode;
    this.running.delete(id);
    this.setState(id, {
      phase: 'exited',
      identity: null,
      exit: { code: exitCode, at: Date.now(), lastLines: this.options.rings.ring(id).tail(this.options.lastLines) },
      reason: `服务已停止${forced ? '（经过强制终止）' : ''}`,
      pid: null,
      endedBy: 'requested',
    });
    this.options.onChanged(id);
    return { ok: true, detail: `${id} 已停止${forced ? '（经过强制终止）' : ''}`, exitCode, forced };
  }

  private async stopDetached(id: string): Promise<StopResult> {
    const tracked = this.detached.get(id);
    let trackedAlive = false;
    if (tracked !== undefined) {
      const confirmed = await this.options.host.confirmIdentity(tracked.identity.pid, tracked.creationTime);
      trackedAlive = confirmed.matches;
      if (!trackedAlive) {
        this.detached.delete(id);
      }
    }
    const attributed = this.options.detachedProcesses(id);
    const targets = new Map<number, StoppableProcess>();
    for (const process of attributed) {
      targets.set(process.pid, {
        pid: process.pid,
        name: process.name,
        startedAtTicks: process.startedAtTicks,
        commandFingerprint: process.commandFingerprint,
      });
    }
    if (tracked !== undefined && trackedAlive && !targets.has(tracked.identity.pid)) {
      targets.set(tracked.identity.pid, {
        pid: tracked.identity.pid,
        name: '',
        startedAtTicks: tracked.identity.startedAtTicks,
        commandFingerprint: null,
      });
    }
    if (targets.size === 0) {
      this.setState(id, {
        phase: 'idle',
        identity: null,
        exit: null,
        reason: tracked === undefined ? `${id} 没有运行中的独立实例` : '记录的独立子进程已消失；未终止任何进程',
        pid: null,
        endedBy: null,
      });
      this.options.onChanged(id);
      return { ok: false, code: 'not_running', detail: `${id} 没有运行中的独立实例`, exitCode: null, forced: false };
    }
    this.setState(id, {
      phase: 'stopping',
      identity: tracked?.identity ?? null,
      exit: null,
      reason: null,
      pid: tracked?.identity.pid ?? null,
      endedBy: null,
    });
    const result = await this.stopper.stop([...targets.values()], id);
    if (result.ok) {
      this.detached.delete(id);
      this.setState(id, {
        phase: 'exited',
        identity: null,
        exit: { code: null, at: Date.now(), lastLines: [] },
        reason: '独立实例已停止',
        pid: null,
        endedBy: 'requested',
      });
      await this.waitUntilGone(result.pids);
    } else if (result.code === 'terminate_failed' || result.code === 'terminate_partial') {
      this.setState(id, {
        phase: 'failed',
        identity: tracked?.identity ?? null,
        exit: null,
        reason: result.detail,
        pid: tracked?.identity.pid ?? null,
        endedBy: null,
      });
    } else {
      this.setState(id, {
        phase: 'idle',
        identity: null,
        exit: null,
        reason: result.detail,
        pid: null,
        endedBy: null,
      });
    }
    this.options.onChanged(id);
    if (result.ok) {
      return { ok: true, detail: result.detail, exitCode: null, forced: false };
    }
    return {
      ok: false,
      code: result.code === 'not_running' ? 'not_running' : 'verification_failed',
      detail: result.detail,
      exitCode: null,
      forced: false,
    };
  }

  private async waitUntilGone(pids: readonly number[]): Promise<void> {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      let alive = false;
      for (const pid of pids) {
        try {
          if (await this.options.host.isProcessAlive(pid)) {
            alive = true;
            break;
          }
        } catch {
          alive = false;
          break;
        }
      }
      if (!alive) {
        return;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 100);
      });
    }
  }

  async restart(spec: ManagedLaunchSpec): Promise<StartResult> {
    if (spec.supervision === 'supervised') {
      if (this.running.has(spec.id)) {
        const stopped = await this.stop(spec.id);
        if (!stopped.ok) {
          return { ok: false, code: 'launch_failed', step: 'stop-before-restart', detail: stopped.detail };
        }
      }
    } else {
      const attributed = this.options.detachedProcesses(spec.id).length > 0;
      if (this.detached.has(spec.id) || attributed) {
        const stopped = await this.stop(spec.id);
        if (!stopped.ok && stopped.code !== 'not_running') {
          return { ok: false, code: 'launch_failed', step: 'stop-before-restart', detail: stopped.detail };
        }
      }
    }
    return this.start(spec);
  }

  async stopAll(): Promise<readonly ManagementResult[]> {
    const ids = [...this.running.keys(), ...this.detached.keys()];
    const results = await Promise.all(ids.map((id) => this.stopForGroup(id)));
    return results;
  }

  private async stopForGroup(id: string): Promise<ManagementResult> {
    const result = await this.stop(id);
    return {
      id,
      action: 'stop',
      accepted: result.ok,
      code: result.ok ? null : (result.code ?? null),
      detail: result.detail,
      identity: null,
      exitCode: result.exitCode,
      pids: [],
    };
  }

  async terminateAll(): Promise<void> {
    this.shuttingDown = true;
    await Promise.all(
      [...this.running.keys()].map(async (id) => {
        try {
          await this.stop(id);
        } catch (error) {
          this.options.logger.warn('Stopping a managed service during shutdown failed', {
            id,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
  }

  forget(id: string): void {
    this.running.delete(id);
    this.detached.delete(id);
    this.states.delete(id);
    this.identities.delete(id);
    this.options.rings.drop(id);
  }

  private handleExit(id: string, code: number | null): void {
    const child = this.running.get(id);
    if (child === undefined || child.stopping) {
      return;
    }
    this.running.delete(id);
    const lastLines = this.options.rings.ring(id).tail(this.options.lastLines);
    const exit: ServiceExitState = { code, at: Date.now(), lastLines };
    this.setState(id, {
      phase: 'exited',
      identity: null,
      exit,
      reason: code === null ? '服务已退出' : `服务已退出，退出码 ${code}`,
      pid: null,
      endedBy: 'unexpected',
    });
    this.options.onEvent({
      id,
      label: id,
      kind: 'exited',
      at: Date.now(),
      exitCode: code,
      lastLines,
      detail: code === null ? '服务已退出，未记录退出状态' : `服务已退出，退出码 ${code}`,
    });
    this.options.onChanged(id);
  }

  private setState(id: string, state: SupervisedServiceState): void {
    this.states.set(id, state);
    this.options.onChanged(id);
  }

  private pwshPath(): string {
    return this.options.host.pwshPath;
  }
}
