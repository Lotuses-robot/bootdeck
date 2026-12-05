import type { HostClient } from '../host/client.ts';
import type { Logger } from '../util/log.ts';

export interface StoppableProcess {
  readonly pid: number;
  readonly name: string;
  readonly startedAtTicks: number | null;
  readonly commandFingerprint: string | null;
}

export type StopGuardCode =
  | 'not_running'
  | 'verification_failed'
  | 'terminate_failed'
  | 'terminate_partial'
  | 'host_unavailable';

export interface StopGuardResult {
  readonly ok: boolean;
  readonly code: StopGuardCode | null;
  readonly detail: string;
  readonly pids: readonly number[];
}

export interface StopGuardOptions {
  readonly host: HostClient;
  readonly logger: Logger;
}

const FILETIME_EPOCH_OFFSET = 504911232000000000n;

export function fileTimeToTicks(fileTime: string | null): number | null {
  if (fileTime === null) {
    return null;
  }
  try {
    return Number(BigInt(fileTime) + FILETIME_EPOCH_OFFSET);
  } catch {
    return null;
  }
}

export function processFingerprint(name: string, pid: number, startedAtTicks: number | null): string {
  return `${name}\u0000${pid}\u0000${startedAtTicks ?? ''}`;
}

export class VerifiedProcessStopper {
  private readonly host: HostClient;
  private readonly logger: Logger;

  constructor(options: StopGuardOptions) {
    this.host = options.host;
    this.logger = options.logger;
  }

  async stop(processes: readonly StoppableProcess[], label: string): Promise<StopGuardResult> {
    if (processes.length === 0) {
      return { ok: false, code: 'not_running', detail: '当前没有可确认归属的进程', pids: [] };
    }
    const opened: { readonly pid: number; readonly handle: number }[] = [];
    for (const process of processes) {
      if (process.startedAtTicks === null || process.startedAtTicks <= 0) {
        await this.closeHandles(opened);
        return {
          ok: false,
          code: 'verification_failed',
          detail: `进程 ${process.pid} 没有记录启动时间，无法确认身份，未终止任何进程`,
          pids: [],
        };
      }
      if (
        process.commandFingerprint !== null &&
        process.commandFingerprint !== processFingerprint(process.name, process.pid, process.startedAtTicks)
      ) {
        await this.closeHandles(opened);
        return {
          ok: false,
          code: 'verification_failed',
          detail: `进程 ${process.pid} 的指纹与观测不一致，未终止任何进程`,
          pids: [],
        };
      }
      let handle: number;
      try {
        handle = await this.host.openTerminateHandle(process.pid);
      } catch {
        await this.closeHandles(opened);
        return {
          ok: false,
          code: 'verification_failed',
          detail: `无法打开进程 ${process.pid} 的终止句柄，未终止任何进程`,
          pids: [],
        };
      }
      opened.push({ pid: process.pid, handle });
      let identity: { readonly alive: boolean; readonly creationTime: string | null };
      try {
        identity = await this.readIdentity(process.pid);
      } catch {
        await this.closeHandles(opened);
        return { ok: false, code: 'host_unavailable', detail: '读取进程身份失败，未终止任何进程', pids: [] };
      }
      if (!identity.alive) {
        await this.closeHandles(opened);
        return {
          ok: false,
          code: 'verification_failed',
          detail: `进程 ${process.pid} 已不在运行，未终止任何进程`,
          pids: [],
        };
      }
      const ticks = fileTimeToTicks(identity.creationTime);
      if (ticks === null || ticks !== process.startedAtTicks) {
        await this.closeHandles(opened);
        return {
          ok: false,
          code: 'verification_failed',
          detail: `进程 ${process.pid} 的启动时间已变化（pid 可能已被回收），未终止任何进程`,
          pids: [],
        };
      }
    }
    const killed: number[] = [];
    for (const entry of opened) {
      let terminated = false;
      try {
        terminated = await this.host.terminateProcessHandle(entry.handle);
      } catch {
        terminated = false;
      }
      if (terminated) {
        killed.push(entry.pid);
      }
    }
    await this.closeHandles(opened);
    if (killed.length === 0) {
      return { ok: false, code: 'terminate_failed', detail: `${label} 的进程终止失败`, pids: [] };
    }
    const detail = `${label} 已停止 ${killed.length} 个进程（pid ${killed.join(', ')}）`;
    const complete = killed.length === opened.length;
    return {
      ok: complete,
      code: complete ? null : 'terminate_partial',
      detail: complete ? detail : `${detail}；${opened.length - killed.length} 个进程未能终止`,
      pids: killed,
    };
  }

  private async readIdentity(pid: number): Promise<{ readonly alive: boolean; readonly creationTime: string | null }> {
    const response = await this.host.request<{ identity?: { alive?: boolean; creationTime?: string } }>({
      tier: 'control',
      queries: ['processIdentity'],
      params: { pid },
    });
    const identity = response.data.identity;
    if (!response.ok || identity === undefined) {
      throw new Error('进程身份查询失败');
    }
    return {
      alive: identity.alive === true,
      creationTime: typeof identity.creationTime === 'string' ? identity.creationTime : null,
    };
  }

  private async closeHandles(entries: readonly { readonly pid: number; readonly handle: number }[]): Promise<void> {
    for (const entry of entries) {
      try {
        await this.host.request({ tier: 'control', queries: ['closeHandle'], params: { handle: entry.handle } });
      } catch {
        this.logger.warn('Closing a verified process handle failed', { pid: entry.pid });
      }
    }
  }
}
