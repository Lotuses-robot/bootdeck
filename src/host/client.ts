import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HostUnavailableError } from '../util/errors.ts';
import type { Logger } from '../util/log.ts';

export type HostTier = 'fast' | 'medium' | 'slow' | 'adopt' | 'control';

export interface HostRequest {
  readonly tier: HostTier;
  readonly queries: readonly string[];
  readonly params?: Record<string, unknown>;
}

export interface HostResponse<T> {
  readonly id: string;
  readonly ok: boolean;
  readonly tier: string;
  readonly duration: number;
  readonly data: T;
  readonly errors?: readonly { query: string | null; code: string; message: string }[];
}

export interface HostHealth {
  readonly status: 'starting' | 'ready' | 'degraded' | 'failed';
  readonly pid: number | null;
  readonly restarts: number;
  readonly lastError: string | null;
  readonly lastResponseAt: number | null;
  readonly consecutiveFailures: number;
}

export interface PowerShellHostOptions {
  readonly pwshPath: string;
  readonly scriptPath: string;
  readonly requestTimeoutMs: number;
  readonly restartBudget: number;
  readonly logger: Logger;
}

interface PendingRequest {
  readonly id: string;
  readonly resolve: (line: string) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export interface HostClient {
  readonly pwshPath: string;
  start(): Promise<{ pid: number }>;
  request<T>(request: HostRequest): Promise<HostResponse<T>>;
  health(): HostHealth;
  refreshCapabilities(): Promise<CapabilitiesProbe>;
  probeToken(): Promise<TokenProbe>;
  probeBootTask(target: BootTaskTarget): Promise<BootTaskProbe>;
  probeFileAcl(path: string): Promise<FileAclProbe>;
  createJob(): Promise<{ created: boolean; limitFlags: number }>;
  assignToJob(pid: number): Promise<void>;
  terminateJob(): Promise<boolean>;
  openTerminateHandle(pid: number): Promise<number>;
  terminateProcessHandle(handle: number): Promise<boolean>;
  confirmIdentity(pid: number, expectedCreationTime: string): Promise<IdentityConfirmation>;
  isProcessAlive(pid: number): Promise<boolean>;
  replayColdStart(): Promise<void>;
  stop(): Promise<void>;
}

export interface CapabilitiesProbe {
  readonly user: string;
  readonly elevated: boolean;
  readonly authentication: string;
  readonly integrityGroups: readonly string[];
}

export interface TokenProbe {
  readonly user: string;
  readonly userSid: string;
  readonly elevated: boolean;
  readonly administrator: boolean;
  readonly integrityRid: number;
  readonly integrityLevel: string;
  readonly authentication: string;
  readonly integrityGroups: readonly string[];
  readonly processId: number;
}

export interface BootTaskTarget {
  readonly taskPath: string;
  readonly taskName: string;
}

export interface BootTaskProbe {
  readonly present: boolean;
  readonly taskPath: string;
  readonly taskName: string;
  readonly xmlHash: string | null;
  readonly runLevel: string | null;
  readonly logonType: string | null;
  readonly userId: string | null;
  readonly userIdSid: string | null;
  readonly triggers: readonly string[];
  readonly actionExecute: string | null;
  readonly actionArguments: string | null;
  readonly actionWorkingDirectory: string | null;
  readonly installId: string | null;
  readonly description: string | null;
  readonly author: string | null;
  readonly enabled: boolean | null;
  readonly state: string | null;
  readonly lastRunTime: number | null;
}

export interface FileAclProbe {
  readonly path: string;
  readonly exists: boolean;
  readonly aclReadable: boolean;
  readonly restrictive: boolean;
  readonly owner: string | null;
  readonly broadAces: readonly { readonly sid: string; readonly rights: string }[];
}

export interface IdentityConfirmation {
  readonly matches: boolean;
  readonly detail: string;
  readonly creationTime: string | null;
  readonly commandLine: string | null;
}

const READY_TIMEOUT_MS = 30000;

export function resolveDefaultPwshPath(env: NodeJS.ProcessEnv = process.env): string {
  const programFiles = env['ProgramFiles'];
  if (programFiles !== undefined) {
    const candidate = join(programFiles, 'PowerShell', '7', 'pwsh.exe');
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const systemRoot = env['SystemRoot'];
  if (systemRoot !== undefined) {
    const candidate = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new HostUnavailableError('在绝对路径下找不到 PowerShell 可执行文件');
}

function containsReplacementCharacter(text: string): boolean {
  return text.includes('�');
}

class HostClientImpl implements HostClient {
  readonly pwshPath: string;
  private readonly options: PowerShellHostOptions;
  private process: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, PendingRequest>();
  private nextId = 0;
  private buffer = '';
  private state: HostHealth = {
    status: 'starting',
    pid: null,
    restarts: 0,
    lastError: null,
    lastResponseAt: null,
    consecutiveFailures: 0,
  };
  private readyWaiter: { resolve: (pid: number) => void; reject: (error: Error) => void; timer: NodeJS.Timeout } | null = null;
  private stopping = false;

  constructor(options: PowerShellHostOptions) {
    this.options = options;
    this.pwshPath = options.pwshPath;
  }

  health(): HostHealth {
    return { ...this.state };
  }

  async start(): Promise<{ pid: number }> {
    if (this.process !== null) {
      throw new Error('PowerShell 主机已在运行');
    }
    const pid = await this.spawnProcess();
    return { pid };
  }

  private spawnProcess(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const child = spawn(
        this.options.pwshPath,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.options.scriptPath],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            DOTNET_CLI_UI_LANGUAGE: 'en',
          },
        },
      );
      this.process = child;
      this.buffer = '';
      child.stdin.setDefaultEncoding('utf8');
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');

      const timer = setTimeout(() => {
        this.readyWaiter = null;
        reject(new HostUnavailableError('PowerShell 主机未在限定时间内报告就绪'));
        child.kill();
      }, READY_TIMEOUT_MS);
      this.readyWaiter = { resolve, reject, timer };

      child.stdin.on('error', () => {
        this.failAllPending(new HostUnavailableError('PowerShell 主机的标准输入已关闭'));
      });

      child.stdout.on('data', (chunk: string) => {        this.buffer += chunk;
        let newlineIndex = this.buffer.indexOf('\n');
        while (newlineIndex >= 0) {
          const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, '');
          this.buffer = this.buffer.slice(newlineIndex + 1);
          this.handleLine(line);
          newlineIndex = this.buffer.indexOf('\n');
        }
      });

      child.stderr.on('data', (chunk: string) => {
        const text = chunk.trim();
        if (text.length > 0) {
          this.options.logger.warn('PowerShell host stderr', { text });
        }
      });

      child.on('error', (error) => {
        this.options.logger.error('PowerShell host process error', { message: error.message });
        this.failAllPending(new HostUnavailableError(`PowerShell 主机出错：${error.message}`));
      });

      child.on('exit', (code, signal) => {
        const wasStopping = this.stopping;
        this.process = null;
        this.state = {
          ...this.state,
          status: wasStopping ? 'failed' : 'degraded',
          pid: null,
          lastError: wasStopping ? this.state.lastError : `主机退出，退出码 ${String(code)}，信号 ${String(signal)}`,
        };
        if (this.readyWaiter !== null) {
          clearTimeout(this.readyWaiter.timer);
          this.readyWaiter.reject(new HostUnavailableError(`PowerShell 主机在启动过程中退出（退出码 ${String(code)}）`));
          this.readyWaiter = null;
        }
        this.failAllPending(new HostUnavailableError('PowerShell 主机已退出'));
        if (!wasStopping) {
          this.options.logger.warn('PowerShell host exited unexpectedly', { code, signal });
        }
      });
    });
  }

  private handleLine(line: string): void {
    if (line.length === 0) {
      return;
    }
    if (containsReplacementCharacter(line)) {
      this.options.logger.error('Rejected host response containing U+FFFD; treating as protocol failure', {
        length: line.length,
      });
      if (this.readyWaiter !== null) {
        const waiter = this.readyWaiter;
        this.readyWaiter = null;
        clearTimeout(waiter.timer);
        waiter.reject(new HostUnavailableError('主机输出不是合法的 UTF-8'));
      }
      this.failAllPending(new HostUnavailableError('主机输出不是合法的 UTF-8'));
      return;
    }

    let parsed: { id?: unknown; ok?: unknown; ready?: unknown; pid?: unknown };
    try {
      parsed = JSON.parse(line) as { id?: unknown; ok?: unknown; ready?: unknown; pid?: unknown };
    } catch {
      this.options.logger.error('Rejected non-JSON line from host', { length: line.length });
      this.failAllPending(new HostUnavailableError('主机输出了非 JSON 行'));
      return;
    }

    if (parsed.ready === true && this.readyWaiter !== null) {
      const waiter = this.readyWaiter;
      this.readyWaiter = null;
      clearTimeout(waiter.timer);
      const pid = typeof parsed.pid === 'number' ? parsed.pid : -1;
      this.state = {
        status: 'ready',
        pid,
        restarts: this.state.restarts,
        lastError: null,
        lastResponseAt: Date.now(),
        consecutiveFailures: 0,
      };
      this.options.logger.info('PowerShell host ready', { pid });
      waiter.resolve(pid);
      return;
    }

    const id = typeof parsed.id === 'string' ? parsed.id : null;
    if (id === null) {
      return;
    }
    const pending = this.pending.get(id);
    if (pending === undefined) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    this.state = { ...this.state, lastResponseAt: Date.now(), consecutiveFailures: 0 };
    pending.resolve(line);
  }

  private failAllPending(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async request<T>(request: HostRequest): Promise<HostResponse<T>> {
    if (this.process === null) {
      await this.ensureRunning();
    }
    const line = await this.sendLine(request);
    if (containsReplacementCharacter(line)) {
      throw new HostUnavailableError('主机响应包含 U+FFFD');
    }
    const response = JSON.parse(line) as HostResponse<T>;
    return response;
  }

  private ensureRunning(): Promise<void> {
    if (this.process !== null) {
      return Promise.resolve();
    }
    if (this.state.restarts >= this.options.restartBudget) {
      this.state = { ...this.state, status: 'failed' };
      return Promise.reject(
        new HostUnavailableError(`PowerShell 主机已失败 ${this.state.restarts} 次，放弃自动重启`),
      );
    }
    return this.restart();
  }

  private async restart(): Promise<void> {
    this.state = { ...this.state, restarts: this.state.restarts + 1, status: 'degraded' };
    this.options.logger.warn('Restarting PowerShell host', { attempt: this.state.restarts });
    const pid = await this.spawnProcess();
    this.state = { ...this.state, pid };
  }

  async replayColdStart(): Promise<void> {
    const response = await this.request<unknown>({ tier: 'slow', queries: ['scheduledTasks'] });
    const capabilities = await this.request<unknown>({ tier: 'medium', queries: ['capabilities'] });
    if (response.ok && capabilities.ok) {
      this.state = { ...this.state, status: 'ready' };
    }
  }

  private sendLine(request: HostRequest): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = this.process;
      if (child === null) {
        reject(new HostUnavailableError('PowerShell 主机未在运行'));
        return;
      }
      this.nextId += 1;
      const id = `${process.pid}-${this.nextId}`;
      const payload = JSON.stringify({
        id,
        tier: request.tier,
        queries: request.queries,
        params: request.params ?? {},
      });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.state = {
          ...this.state,
          consecutiveFailures: this.state.consecutiveFailures + 1,
          lastError: `请求 ${id} 在 ${this.options.requestTimeoutMs} ms 后超时`,
        };
        this.options.logger.warn('Host request timed out', { id, tier: request.tier });
        reject(new HostUnavailableError(`主机请求在 ${this.options.requestTimeoutMs} ms 后超时`));
        child.kill();
      }, this.options.requestTimeoutMs);

      this.pending.set(id, { id, resolve, reject, timer });
      try {
        child.stdin.write(`${payload}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new HostUnavailableError(`PowerShell 主机的标准输入不可写：${error instanceof Error ? error.message : String(error)}`));
      }
    });
  }

  async refreshCapabilities(): Promise<CapabilitiesProbe> {
    const response = await this.request<{ capabilities: CapabilitiesProbe }>({
      tier: 'medium',
      queries: ['capabilities'],
    });
    const capabilities = response.data.capabilities;
    if (response.ok !== true || capabilities === undefined) {
      throw new HostUnavailableError('能力探测没有返回数据');
    }
    return capabilities;
  }

  async probeToken(): Promise<TokenProbe> {
    const response = await this.request<{ capability?: TokenProbe }>({
      tier: 'control',
      queries: ['token'],
    });
    const capability = response.data.capability;
    if (response.ok !== true || capability === undefined) {
      throw new HostUnavailableError('令牌探测没有返回数据');
    }
    return capability;
  }

  async probeBootTask(target: BootTaskTarget): Promise<BootTaskProbe> {
    const response = await this.request<{ bootTask?: BootTaskProbe }>({
      tier: 'control',
      queries: ['bootTask'],
      params: { taskPath: target.taskPath, taskName: target.taskName },
    });
    const task = response.data.bootTask;
    if (response.ok !== true || task === undefined) {
      throw new HostUnavailableError('开机任务探测没有返回数据');
    }
    return task;
  }

  async probeFileAcl(path: string): Promise<FileAclProbe> {
    const response = await this.request<{ fileAcl?: FileAclProbe }>({
      tier: 'control',
      queries: ['fileAcl'],
      params: { path },
    });
    const acl = response.data.fileAcl;
    if (response.ok !== true || acl === undefined) {
      throw new HostUnavailableError('文件 ACL 探测没有返回数据');
    }
    return acl;
  }

  async createJob(): Promise<{ created: boolean; limitFlags: number }> {
    const response = await this.request<{ job?: { created: boolean; limitFlags: number } }>({
      tier: 'control',
      queries: ['jobCreate'],
    });
    const job = response.data.job;
    if (response.ok !== true || job === undefined) {
      throw new HostUnavailableError(this.firstControlError(response) ?? 'Job Object 创建失败');
    }
    return job;
  }

  async assignToJob(pid: number): Promise<void> {
    const response = await this.request<{ assigned?: number }>({
      tier: 'control',
      queries: ['jobAssign'],
      params: { pid },
    });
    if (response.ok !== true || response.data.assigned === undefined) {
      throw new HostUnavailableError(this.firstControlError(response) ?? `无法把进程 ${pid} 加入 Job Object`);
    }
  }

  async terminateJob(): Promise<boolean> {
    const response = await this.request<{ terminated?: boolean }>({
      tier: 'control',
      queries: ['jobTerminate'],
    });
    return response.ok === true && response.data.terminated === true;
  }

  async openTerminateHandle(pid: number): Promise<number> {
    const response = await this.request<{ handle?: number }>({
      tier: 'control',
      queries: ['openTerminateHandle'],
      params: { pid },
    });
    const handle = response.data.handle;
    if (response.ok !== true || typeof handle !== 'number' || handle === 0) {
      throw new HostUnavailableError(this.firstControlError(response) ?? `无法为进程 ${pid} 打开终止句柄`);
    }
    return handle;
  }

  async terminateProcessHandle(handle: number): Promise<boolean> {
    if (handle === 0) {
      return false;
    }
    const response = await this.request<{ terminated?: boolean }>({
      tier: 'control',
      queries: ['terminateProcessHandle'],
      params: { handle },
    });
    return response.ok === true && response.data.terminated === true;
  }

  async confirmIdentity(pid: number, expectedCreationTime: string): Promise<IdentityConfirmation> {
    const response = await this.request<{ identity?: { creationTime?: string; commandLine?: string; alive?: boolean } }>({
      tier: 'control',
      queries: ['processIdentity'],
      params: { pid },
    });
    const identity = response.data.identity;
    if (response.ok !== true || identity === undefined) {
      return { matches: false, detail: this.firstControlError(response) ?? `无法检查进程 ${pid}`, creationTime: null, commandLine: null };
    }
    if (identity.alive !== true) {
      return { matches: false, detail: `进程 ${pid} 已不在运行`, creationTime: identity.creationTime ?? null, commandLine: null };
    }
    const creationTime = identity.creationTime ?? null;
    if (creationTime !== expectedCreationTime) {
      return {
        matches: false,
        detail: `进程 ${pid} 当前的创建时间是 ${creationTime ?? 'unknown'}，而本控制器启动它时记录的是 ${expectedCreationTime}；pid 已被回收`,
        creationTime,
        commandLine: identity.commandLine ?? null,
      };
    }
    return { matches: true, detail: `进程 ${pid} 的创建时间仍为 ${expectedCreationTime}`, creationTime, commandLine: identity.commandLine ?? null };
  }

  async isProcessAlive(pid: number): Promise<boolean> {
    const response = await this.request<{ identity?: { alive?: boolean } }>({
      tier: 'control',
      queries: ['processIdentity'],
      params: { pid },
    });
    return response.ok === true && response.data.identity?.alive === true;
  }

  private async closeJob(): Promise<void> {
    if (this.state.status !== 'ready' || this.process === null) {
      return;
    }
    try {
      await this.request<{ closed?: boolean }>({ tier: 'control', queries: ['jobClose'] });
    } catch (error) {
      this.options.logger.warn('Closing the Job Object through the host failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private firstControlError(response: HostResponse<unknown>): string | null {
    const first = response.errors?.[0];
    return first === undefined ? null : `${first.code}: ${first.message}`;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.closeJob();
    const child = this.process;
    if (child === null) {
      this.state = { ...this.state, status: 'failed', pid: null };
      return;
    }
    this.failAllPending(new HostUnavailableError('PowerShell 主机正在停止'));
    await new Promise<void>((resolve) => {
      const done = (): void => {
        resolve();
      };
      child.once('exit', done);
      try {
        child.stdin.end();
      } catch {
        child.kill();
      }
      const forceTimer = setTimeout(() => {
        if (this.process !== null) {
          child.kill();
        }
      }, 3000);
      forceTimer.unref();
    });
    this.process = null;
    this.state = { ...this.state, status: 'failed', pid: null };
  }
}

export function createPowerShellHost(options: PowerShellHostOptions): HostClient {
  return new HostClientImpl(options);
}
