import type { AttributionKind, ItemFamily, ItemSource, Provenance, ServicePhase } from './types';

export const SOURCE_LABELS: Readonly<Record<ItemSource, string>> = {
  'run-key': '注册表 Run',
  'run-once-key': '注册表 RunOnce',
  'startup-folder': '启动文件夹',
  'logon-task': '计划任务',
  'auto-service': 'Windows 服务',
  managed: '托管服务',
};

export const SHORT_SOURCE_LABELS: Readonly<Record<ItemSource, string>> = {
  'run-key': 'Run 键',
  'run-once-key': 'RunOnce 键',
  'startup-folder': '启动文件夹',
  'logon-task': '计划任务',
  'auto-service': '服务',
  managed: '托管',
};

export const ATTRIBUTION_LABELS: Readonly<Record<AttributionKind, string>> = {
  direct: '直接对应',
  'service-host': '系统服务进程',
  'shared-host': '与其他服务共用进程',
  launcher: '由启动脚本启动',
  'port-unverified': '按端口判断',
  unavailable: '进程不可见',
  external: '外部启动',
  none: '未找到进程',
};

export const ATTRIBUTION_HINTS: Readonly<Record<AttributionKind, string>> = {
  direct: '这台进程就是它自己',
  'service-host': '它作为系统服务运行，资源计入承载它的服务进程',
  'shared-host': '这个进程同时承载多个服务，资源无法拆分到单个服务',
  launcher: '它由启动脚本拉起，资源计入脚本启动的进程',
  'port-unverified': '按端口判断归属，未经进程关系确认',
  unavailable: '系统说它在运行，但进程列表里找不到对应进程',
  external: '进程由外部启动，不受控制器监督',
  none: '这一轮没有找到对应进程',
};

export const PROVENANCE_LABELS: Readonly<Record<Provenance, string>> = {
  'third-party': '第三方',
  microsoft: '微软',
  unknown: '未知来源',
};

export function reasonText(reason: string | null): string | null {
  if (reason === null || reason.length === 0) {
    return null;
  }
  return reason;
}

const ATTRIBUTION_NOTES: Readonly<Record<AttributionKind, string | null>> = {
  direct: null,
  'service-host': null,
  launcher: null,
  none: '未找到对应进程',
  unavailable: '进程不可见',
  'port-unverified': '未确认对应进程',
  'shared-host': '与其他服务共用进程',
  external: '外部',
};

export function attributionNote(kind: AttributionKind): string | null {
  return ATTRIBUTION_NOTES[kind];
}

export type BadgeTone = 'ok' | 'warn' | 'err' | 'idle' | 'stale' | 'muted';

export interface StatusBadge {
  readonly text: string;
  readonly tone: BadgeTone;
  readonly hint: string | null;
}

export interface StatusInput {
  readonly family: ItemFamily;
  readonly observed: string;
  readonly stale: boolean;
  readonly phase: ServicePhase | null;
  readonly enabled: boolean | null;
  readonly expected: 'should-run' | 'should-stop';
  readonly reason: string | null;
  readonly liveProcesses: number;
}

export interface StatusSnapshot {
  readonly family: ItemFamily;
  readonly observation: { readonly observed: string; readonly stale: boolean; readonly reason: string | null };
  readonly service: { readonly phase: ServicePhase } | null;
  readonly enabled: boolean | null;
  readonly expected: 'should-run' | 'should-stop';
  readonly processes: readonly unknown[];
  readonly definition: { readonly label: string };
}

export function statusInputOf(snapshot: StatusSnapshot): StatusInput {
  return {
    family: snapshot.family,
    observed: snapshot.observation.observed,
    stale: snapshot.observation.stale,
    phase: snapshot.service === null ? null : snapshot.service.phase,
    enabled: snapshot.enabled,
    expected: snapshot.expected,
    reason: snapshot.observation.reason,
    liveProcesses: snapshot.processes.length,
  };
}

export function badgeFor(input: StatusInput): StatusBadge {
  if (input.stale || input.observed === 'unknown') {
    return {
      text: '状态未知',
      tone: 'stale',
      hint: reasonText(input.reason) ?? '采集源过期，最后一次可信观测不再被断言',
    };
  }
  if (input.family === 'managed') {
    const hint = reasonText(input.reason);
    if (input.phase === 'failed') {
      return { text: '启动失败', tone: 'err', hint };
    }
    if (input.phase === 'starting') {
      return { text: '启动中', tone: 'warn', hint: null };
    }
    if (input.phase === 'stopping') {
      return { text: '停止中', tone: 'warn', hint: null };
    }
    if (input.phase === 'running' || input.liveProcesses > 0) {
      return { text: '运行中', tone: 'ok', hint };
    }
    return { text: '已停止', tone: 'idle', hint };
  }
  if (input.observed === 'running' || input.liveProcesses > 0) {
    return { text: '运行中', tone: 'ok', hint: reasonText(input.reason) };
  }
  return { text: '未运行', tone: 'idle', hint: reasonText(input.reason) };
}

export function rowTone(input: StatusInput, cpuPercent: number | null): 'fault' | 'attention' | 'normal' {
  if (input.family === 'managed' && input.phase === 'failed') {
    return 'fault';
  }
  if (input.expected === 'should-run' && !input.stale) {
    const notRunning =
      input.family === 'managed'
        ? input.phase !== 'running' && input.phase !== 'starting' && input.liveProcesses === 0
        : input.liveProcesses === 0 && input.observed !== 'running';
    if (notRunning) {
      return 'fault';
    }
  }
  if (input.observed === 'running' && cpuPercent !== null && cpuPercent >= 40) {
    return 'attention';
  }
  return 'normal';
}
