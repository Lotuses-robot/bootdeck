import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '../util/log.ts';
import type { ReapingHealth } from '../model/types.ts';

const KILL_ON_JOB_CLOSE = 0x2000;
const START_TIMEOUT_MS = 30000;
const CALL_TIMEOUT_MS = 15000;

interface ReaperHealthSnapshot extends ReapingHealth {
  readonly helperPid: number | null;
}

export interface ChildProcessReaper {
  readonly health: ReaperHealthSnapshot;
  warmUp(): Promise<void>;
  adopt(pid: number): Promise<void>;
  terminateAll(): Promise<boolean>;
  stop(): Promise<void>;
}

interface HelperResponse {
  readonly ok?: unknown;
  readonly created?: unknown;
  readonly limitFlags?: unknown;
  readonly assigned?: unknown;
  readonly terminated?: unknown;
  readonly error?: unknown;
}

interface ReaperLauncher {
  readonly pwshPath: string;
  readonly scriptPath: string;
}

interface HelperProcess {
  readonly child: ReturnType<typeof spawn>;
  readonly pid: number | null;
  readonly call: (payload: Record<string, unknown>) => Promise<HelperResponse>;
  readonly close: () => Promise<void>;
}

function startHelper(launcher: ReaperLauncher, logger: Logger): Promise<HelperProcess> {
  return new Promise<HelperProcess>((resolveStart, rejectStart) => {
    const child = spawn(
      launcher.pwshPath,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher.scriptPath],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en' } },
    );
    child.stdin.setDefaultEncoding('utf8');
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    let buffer = '';
    let ready = false;
    const pending: ((response: HelperResponse) => void)[] = [];

    const readyTimer = setTimeout(() => {
      rejectStart(new Error('Job Object 辅助进程未在限定时间内报告就绪'));
      child.kill();
    }, START_TIMEOUT_MS);

    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
        if (line.length === 0) {
          continue;
        }
        let parsed: { ready?: unknown; ok?: unknown };
        try {
          parsed = JSON.parse(line) as { ready?: unknown; ok?: unknown };
        } catch {
          logger.warn('Job Object helper emitted a non-JSON line', { length: line.length });
          continue;
        }
        if (parsed.ready === true && !ready) {
          ready = true;
          clearTimeout(readyTimer);
          resolveStart(helper);
          continue;
        }
        const next = pending.shift();
        if (next !== undefined) {
          next(parsed as HelperResponse);
        }
      }
    });

    child.stderr.on('data', (chunk: string) => {
      const text = chunk.trim();
      if (text.length > 0) {
        logger.warn('Job Object helper stderr', { text });
      }
    });

    const helper: HelperProcess = {
      child,
      pid: child.pid ?? null,
      call: (payload) =>
        new Promise<HelperResponse>((resolveCall, rejectCall) => {
          if (child.exitCode !== null || child.stdin.destroyed) {
            rejectCall(new Error('Job Object 辅助进程未在运行'));
            return;
          }
          const timer = setTimeout(() => {
            const position = pending.indexOf(settle);
            if (position >= 0) {
              pending.splice(position, 1);
            }
            rejectCall(new Error(`Job Object 辅助进程调用 "${String(payload['op'])}" 在 ${CALL_TIMEOUT_MS} ms 后超时`));
          }, CALL_TIMEOUT_MS);
          const settle = (response: HelperResponse): void => {
            clearTimeout(timer);
            resolveCall(response);
          };
          pending.push(settle);
          try {
            child.stdin.write(`${JSON.stringify(payload)}\n`);
          } catch (error) {
            clearTimeout(timer);
            const position = pending.indexOf(settle);
            if (position >= 0) {
              pending.splice(position, 1);
            }
            rejectCall(error instanceof Error ? error : new Error(String(error)));
          }
        }),
      close: () =>
        new Promise<void>((resolveClose) => {
          if (child.exitCode !== null) {
            resolveClose();
            return;
          }
          const timer = setTimeout(() => {
            child.kill();
            resolveClose();
          }, 3000);
          timer.unref();
          child.once('exit', () => {
            clearTimeout(timer);
            resolveClose();
          });
          try {
            child.stdin.end();
          } catch {
            child.kill();
          }
        }),
    };

    child.on('error', (error) => {
      clearTimeout(readyTimer);
      if (!ready) {
        rejectStart(new Error(`Job Object 辅助进程启动失败：${error.message}`));
      }
      pending.splice(0).forEach((settle) => {
        settle({ ok: false, error: error.message });
      });
    });

    child.on('exit', (code, signal) => {
      clearTimeout(readyTimer);
      if (!ready) {
        rejectStart(new Error(`Job Object 辅助进程在就绪前退出（退出码 ${String(code)}，信号 ${String(signal)}）`));
      }
      pending.splice(0).forEach((settle) => {
        settle({ ok: false, error: `Job Object 辅助进程已退出（退出码 ${String(code)}）` });
      });
    });
  });
}

class JobObjectReaper implements ChildProcessReaper {
  private readonly launcher: ReaperLauncher;
  private readonly logger: Logger;
  private helper: HelperProcess | null = null;
  private starting: Promise<HelperProcess> | null = null;
  private jobReady = false;
  private lastError: string | null = null;
  private readonly assigned = new Set<number>();

  constructor(launcher: ReaperLauncher, logger: Logger) {
    this.launcher = launcher;
    this.logger = logger;
  }

  get health(): ReaperHealthSnapshot {
    return {
      available: true,
      jobCreated: this.jobReady,
      killOnClose: this.jobReady,
      assignedProcesses: this.assigned.size,
      lastError: this.lastError,
      helperPid: this.helper?.pid ?? null,
    };
  }

  private async ensureHelper(): Promise<HelperProcess> {
    if (this.helper !== null) {
      return this.helper;
    }
    this.starting ??= startHelper(this.launcher, this.logger).finally(() => {
      this.starting = null;
    });
    this.helper = await this.starting;
    return this.helper;
  }

  private async ensureJob(helper: HelperProcess): Promise<void> {
    if (this.jobReady) {
      return;
    }
    const response = await helper.call({ op: 'create' });
    const limitFlags = typeof response.limitFlags === 'number' ? response.limitFlags : null;
    if (response.ok !== true || limitFlags === null) {
      throw new Error(typeof response.error === 'string' ? response.error : 'Job Object 辅助进程没有回报限制标志');
    }
    if ((limitFlags & KILL_ON_JOB_CLOSE) !== KILL_ON_JOB_CLOSE) {
      throw new Error(`Job Object 缺少 JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE（标志 0x${limitFlags.toString(16)}）`);
    }
    this.jobReady = true;
    this.lastError = null;
    this.logger.info('Job Object established for child reaping', { limitFlags });
  }

  async warmUp(): Promise<void> {
    try {
      const helper = await this.ensureHelper();
      await this.ensureJob(helper);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.error('Job Object reaping could not be established', { message: this.lastError });
    }
  }

  async adopt(pid: number): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error(`无法接管进程 ${String(pid)}：它不是正整数`);
    }
    try {
      const helper = await this.ensureHelper();
      await this.ensureJob(helper);
      const response = await helper.call({ op: 'assign', pid });
      if (response.ok !== true) {
        throw new Error(typeof response.error === 'string' ? response.error : `Job Object 辅助进程拒绝了进程 ${pid}`);
      }
      this.assigned.add(pid);
      this.lastError = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastError = message;
      this.logger.error('Failed to place a child process in the Job Object', { pid, message });
      throw error;
    }
  }

  async terminateAll(): Promise<boolean> {
    const helper = this.helper;
    if (!this.jobReady || helper === null) {
      return true;
    }
    try {
      const response = await helper.call({ op: 'terminate' });
      this.assigned.clear();
      if (response.ok !== true) {
        this.lastError = typeof response.error === 'string' ? response.error : 'Job Object 终止失败';
        return false;
      }
      this.lastError = null;
      return response.terminated === true;
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to terminate the Job Object', { message: this.lastError });
      return false;
    }
  }

  async stop(): Promise<void> {
    const helper = this.helper;
    this.helper = null;
    this.jobReady = false;
    this.assigned.clear();
    if (helper === null) {
      return;
    }
    await helper.close();
  }
}

export interface ReaperOptions {
  readonly enabled: boolean;
  readonly pwshPath: string | null;
  readonly logger: Logger;
}

class UnavailableReaper implements ChildProcessReaper {
  private readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
  }

  get health(): ReaperHealthSnapshot {
    return { available: false, jobCreated: false, killOnClose: false, assignedProcesses: 0, lastError: this.reason, helperPid: null };
  }

  async adopt(_pid: number): Promise<void> {
    throw new Error(this.reason);
  }

  async warmUp(): Promise<void> {
    return;
  }

  async terminateAll(): Promise<boolean> {
    return false;
  }

  async stop(): Promise<void> {
    return;
  }
}

function helperScriptPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'Job.ps1');
}

export function createChildProcessReaper(options: ReaperOptions): ChildProcessReaper {
  if (!options.enabled) {
    return new UnavailableReaper('设置中已关闭子进程回收');
  }
  if (options.pwshPath === null) {
    return new UnavailableReaper('没有可用的 PowerShell 可执行文件，无法运行 Job Object 回收');
  }
  const scriptPath = helperScriptPath();
  if (!existsSync(scriptPath)) {
    return new UnavailableReaper(`Job Object 辅助脚本缺失：${scriptPath}`);
  }
  return new JobObjectReaper({ pwshPath: options.pwshPath, scriptPath }, options.logger);
}
