import type { ControllerConfig, ManagedItemDefinition } from '../config/schema.ts';
import { templateKeyFor } from '../config/template.ts';
import type { AutostartSnapshot, MediumSample, PortEntry, RawProcess, ScheduledTaskRecord, ServiceRecord, StartupFolderEntry } from '../collect/types.ts';
import { autostartIdentityKey, managedIdentityKey } from '../collect/identity.ts';
import { statSync } from 'node:fs';
import type {
  AnomalyCheck,
  AnomalyEntry,
  AnomalyKind,
  AutostartTarget,
  BootSnapshot,
  CapabilityFlags,
  ControllerSnapshot,
  ExpectedState,
  HealthSnapshot,
  HostSeriesAppend,
  IncrementalFrame,
  ItemObservationState,
  ItemSampleAppend,
  ItemSource,
  ManagedItemSnapshot,
  ObservedState,
  PortObservation,
  ProcessObservation,
  Provenance,
  ReapingHealth,
  SnapshotView,
  SupervisedServiceState,
} from './types.ts';
import { formatCommandLine } from '../execute/supervisor.ts';
import { IDLE_SERVICE_STATE } from './types.ts';
import { adoptedStartSupport } from './launch.ts';
import type { SampleRing, SampleRingRegistry } from './ring.ts';
import { classifyProvenance, isNotable } from './provenance.ts';
import {
  attributeProcesses,
  attributeSupervised,
  buildPortOwners,
  buildProcessIndex,
  EMPTY_ATTRIBUTION,
  instanceEntriesFromIndex,
  instanceEntriesFromTree,
  isEmptyAttribution,
  readLauncherTargets,
  scanDeclaredInstances,
  type Attribution,
  type AttributionTarget,
  type IndexedProcess,
  type LauncherTarget,
} from './attribution.ts';

export interface CapabilityState {
  readonly elevated: boolean;
  readonly user: string;
}

export interface HostHealthView {
  readonly status: string;
  readonly pid: number | null;
  readonly restarts: number;
  readonly lastError: string | null;
}

export interface SamplingStatsView {
  readonly lastFastAt: number | null;
  readonly lastMediumAt: number | null;
  readonly lastSlowAt: number | null;
  readonly fastFailures: number;
  readonly mediumFailures: number;
  readonly slowFailures: number;
  readonly lastFailure: string | null;
  readonly fastCycles: number;
}

export interface GapFlags {
  readonly fast: boolean;
  readonly medium: boolean;
  readonly slow: boolean;
}

export interface StateModelOptions {
  readonly config: () => ControllerConfig;
  readonly capabilities: () => CapabilityState;
  readonly rings: SampleRingRegistry;
  readonly hostRing: SampleRing;
  readonly hostHealth: () => HostHealthView;
  readonly samplingStats: () => SamplingStatsView;
  readonly bootStatus: () => BootSnapshot;
  readonly reapingHealth: () => ReapingHealth;
  readonly serviceState: (definitionId: string) => SupervisedServiceState | null;
  readonly coreCount: number;
  readonly protectedTaskFullName: string;
}

interface LiveProcess {
  readonly pid: number;
  readonly name: string;
  readonly cpuSeconds: number | null;
  readonly workingSetBytes: number;
  readonly startedAtTicks: number | null;
}

interface FastCycle {
  readonly at: number;
  readonly byPid: ReadonlyMap<number, LiveProcess>;
}

interface AdoptedSeed {
  readonly id: string;
  readonly source: ItemSource;
  readonly label: string;
  readonly command: string | null;
  readonly executablePath: string | null;
  readonly processPath: string | null;
  readonly executableResolved: boolean;
  readonly provenance: Provenance;
  readonly sourceDetail: string;
  readonly scope: 'current-user' | 'machine';
  readonly target: AutostartTarget | null;
  readonly enabled: boolean;
  readonly inferred: boolean;
  readonly observed: ObservedState;
  readonly observedReason: string | null;
  readonly servicePid: number | null;
  readonly serviceRunning: boolean;
  readonly serviceImagePath: string | null;
}

interface ItemRecord {
  readonly id: string;
  readonly target: AttributionTarget | null;
  readonly snapshot: ManagedItemSnapshot;
}

const APPROVAL_KEY_BY_RUN_KEY: Readonly<Record<string, 'Run' | 'Run32' | undefined>> = {
  Run: 'Run',
  Run32: 'Run32',
};

export interface ExecutableResolution {
  readonly path: string | null;
  readonly resolved: boolean;
}

function isExistingFile(candidate: string): boolean {
  try {
    return statSync(candidate, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

const EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set(['.exe', '.com', '.bat', '.cmd', '.vbs', '.lnk', '.ps1']);

function hasExecutableExtension(candidate: string): boolean {
  const dot = candidate.lastIndexOf('.');
  if (dot <= 0) {
    return false;
  }
  return EXECUTABLE_EXTENSIONS.has(candidate.slice(dot).toLowerCase());
}

export function resolveExecutable(command: string | null): ExecutableResolution {
  if (command === null) {
    return { path: null, resolved: false };
  }
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { path: null, resolved: false };
  }
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    if (end <= 1) {
      return { path: null, resolved: false };
    }
    const quoted = trimmed.slice(1, end);
    return { path: quoted, resolved: isExistingFile(quoted) };
  }
  const boundaries: number[] = [];
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] === ' ') {
      boundaries.push(index);
    }
  }
  const attempts: string[] = [trimmed];
  for (const index of boundaries) {
    attempts.push(trimmed.slice(0, index));
  }
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const candidate = attempts[index];
    if (candidate === undefined || candidate.length === 0) {
      continue;
    }
    if (!hasExecutableExtension(candidate)) {
      continue;
    }
    if (isExistingFile(candidate)) {
      return { path: candidate, resolved: true };
    }
  }
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const candidate = attempts[index];
    if (candidate === undefined || candidate.length === 0) {
      continue;
    }
    if (isExistingFile(candidate)) {
      return { path: candidate, resolved: true };
    }
  }
  const firstToken = attempts[attempts.length - 1] ?? trimmed;
  return { path: firstToken, resolved: false };
}

function decodeApprovedState(bytes: string | null): { enabled: boolean | null; inferred: boolean } {
  if (bytes === null) {
    return { enabled: null, inferred: true };
  }
  const raw = Buffer.from(bytes, 'base64');
  if (raw.length < 4) {
    return { enabled: null, inferred: true };
  }
  const flags = raw.readInt32LE(0);
  const hasTimestamp = raw.length >= 12 && raw.readBigInt64LE(4) !== 0n;
  return { enabled: (flags & 0x01) === 0, inferred: !hasTimestamp };
}

function approvalKey(scope: string, key: string, name: string): string {
  return `${scope}\u0000${key}\u0000${name.toLowerCase()}`;
}

function expectedFor(definition: ManagedItemDefinition): ExpectedState {
  return definition.startWithController && !definition.disabled ? 'should-run' : 'should-stop';
}

function noProcessReason(attribution: Attribution): string {
  switch (attribution.kind) {
    case 'shared-host':
      return attribution.detail ?? '服务由共用的 svchost 进程承载';
    case 'unavailable':
      return attribution.detail ?? '宿主进程在进程列表中不可见';
    case 'port-unverified':
      return attribution.detail ?? '按声明的端口判断归属，未经进程父子关系确认';
    case 'none':
      return '没有找到与它对应的进程';
    default:
      return attribution.detail ?? '这一轮没有存活进程归入该条目';
  }
}

const CHECKS: readonly { readonly kind: AnomalyKind; readonly label: string; readonly description: string }[] = [
  {
    kind: 'startup-failed',
    label: '托管服务启动失败',
    description: '控制器拉起托管服务时失败，或服务刚启动就意外退出。持续出现说明服务本身无法运行。',
  },
  {
    kind: 'expected-running-but-stopped',
    label: '期望运行但未运行',
    description: '设为随控制器启动、但当前没有存活进程的托管服务。',
  },
  {
    kind: 'attributed-process-gone',
    label: '进程存活但归属丢失',
    description: '托管服务的子进程仍在，但本周期没能把进程归到该条目。',
  },
  {
    kind: 'port-conflict',
    label: '端口被多个进程争用',
    description: '同一个端口被两个以上分属不同对象的进程监听，通常是重复拉起或启动顺序错误。',
  },
  {
    kind: 'collection-degraded',
    label: '采集中断或降级',
    description: '采集周期被拖长、主机不可用或开机任务异常，此时其余检查结论可能不可靠。',
  },
];

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return `${seconds} 秒`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分钟`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小时` : `${Math.floor(hours / 24)} 天`;
}

function startupFailureDetail(service: SupervisedServiceState): string {
  if (service.phase === 'failed') {
    return service.reason ?? '服务启动失败';
  }
  const exit = service.exit;
  if (exit === null) {
    return '服务启动后立即退出';
  }
  return exit.code === null ? '子进程意外退出，未返回退出码' : `子进程退出码 ${exit.code}`;
}

function degradationDetail(health: HealthSnapshot): string {
  if (health.hostStatus !== 'ready') {
    return `采集主机状态为 ${health.hostStatus}`;
  }
  const tiers: string[] = [];
  if (health.gaps.fast) {
    tiers.push('快档');
  }
  if (health.gaps.medium) {
    tiers.push('中档');
  }
  if (health.gaps.slow) {
    tiers.push('慢档');
  }
  if (tiers.length > 0) {
    return `${tiers.join('、')}采集中断`;
  }
  if (health.boot.anomalous) {
    return '开机任务状态异常';
  }
  return health.lastError ?? '采集降级';
}

export class StateModel {
  private readonly options: StateModelOptions;
  private readonly resolutionCache = new Map<string, ExecutableResolution>();
  private medium: MediumSample | null = null;
  private slowTasks: readonly ScheduledTaskRecord[] = [];
  private fast: FastCycle | null = null;
  private index: Map<number, IndexedProcess> | null = null;
  private portOwners: Map<number, readonly number[]> = new Map();
  private sampledAt: number | null = null;
  private items = new Map<string, ItemRecord>();
  private revision = 0;
  private snapshotCache: ControllerSnapshot | null = null;
  private changedIds = new Set<string>();
  private removedIds = new Set<string>();
  private appendedIds = new Set<string>();
  private emittedAt = new Map<string, number>();
  private portsChanged = false;
  private lastAnomalyKey = '';
  private gaps: GapFlags = { fast: false, medium: false, slow: false };
  private hostLatest: { readonly cpuPercent: number | null; readonly memoryBytes: number | null } | null = null;
  private hostEmittedAt = 0;

  constructor(options: StateModelOptions) {
    this.options = options;
  }

  get currentRevision(): number {
    return this.revision;
  }

  recordGap(tier: 'fast' | 'medium' | 'slow', at: number): void {
    this.gaps = { ...this.gaps, [tier]: true };
    if (tier === 'fast') {
      this.options.hostRing.pushGap(at);
    }
    for (const id of this.options.rings.keys()) {
      this.options.rings.ring(id).pushGap(at);
      this.appendedIds.add(id);
    }
    this.invalidate();
  }

  ingestMedium(sample: MediumSample): void {
    this.medium = sample;
    this.portsChanged = true;
    this.portOwners = buildPortOwners(sample.ports);
    this.gaps = { ...this.gaps, medium: false };
    this.rebuildIndex();
    this.reconcile();
  }

  ingestSlow(tasks: readonly ScheduledTaskRecord[]): void {
    this.slowTasks = tasks;
    this.gaps = { ...this.gaps, slow: false };
    this.reconcile();
  }

  ingestFast(sample: { at: number; processes: readonly RawProcess[] }): void {
    this.gaps = { ...this.gaps, fast: false };
    const byPid = new Map<number, LiveProcess>();
    for (const process of sample.processes) {
      byPid.set(process.pid, {
        pid: process.pid,
        name: process.name,
        cpuSeconds: process.cpuSeconds,
        workingSetBytes: process.workingSetBytes,
        startedAtTicks: process.startedAtTicks,
      });
    }
    const previous = this.fast;
    this.fast = { at: sample.at, byPid };
    this.rebuildIndex();
    this.recordSamples(previous, sample.at - (this.sampledAt ?? sample.at), sample.at);
    this.reconcile();
  }

  private rebuildIndex(): void {
    if (this.fast === null) {
      this.index = null;
      return;
    }
    this.index = buildProcessIndex(this.fast.byPid.values(), this.medium?.processTree ?? []);
  }

  private attributionFor(record: ItemRecord): Attribution {
    if (this.index === null) {
      return EMPTY_ATTRIBUTION;
    }
    if (record.snapshot.family === 'managed') {
      const identity = record.snapshot.service?.identity ?? null;
      if (identity !== null) {
        return attributeSupervised(identity, this.index);
      }
      const executablePath = record.snapshot.definition.executablePath;
      if (executablePath === null) {
        return EMPTY_ATTRIBUTION;
      }
      const match = scanDeclaredInstances(
        executablePath,
        record.snapshot.definition.args ?? [],
        instanceEntriesFromIndex(this.index),
      );
      return match.pids.length > 0 ? { kind: 'external', pids: match.pids, detail: null } : EMPTY_ATTRIBUTION;
    }
    return record.target === null ? EMPTY_ATTRIBUTION : attributeProcesses(record.target, this.index);
  }

  private recordSamples(previous: FastCycle | null, elapsedMs: number, at: number): void {
    if (this.index === null) {
      this.options.hostRing.pushGap(at);
      return;
    }
    const elapsedSeconds = elapsedMs / 1000;
    let hostCpu = 0;
    let hostCpuKnown = false;
    let hostMemory = 0;
    let hostMemoryKnown = false;
    for (const record of this.items.values()) {
      const attribution = this.attributionFor(record);
      if (isEmptyAttribution(attribution)) {
        this.options.rings.ring(record.id).pushGap(at);
        this.appendedIds.add(record.id);
        continue;
      }
      let memorySum = 0;
      let cpuSum = 0;
      let cpuKnown = false;
      for (const pid of attribution.pids) {
        const process = this.index.get(pid);
        if (process === undefined) {
          continue;
        }
        memorySum += process.workingSetBytes;
        if (previous === null || elapsedSeconds <= 0 || process.cpuSeconds === null) {
          continue;
        }
        const prior = previous.byPid.get(pid);
        if (prior === undefined || prior.cpuSeconds === null) {
          continue;
        }
        const delta = process.cpuSeconds - prior.cpuSeconds;
        if (delta < 0) {
          continue;
        }
        cpuSum += (delta / elapsedSeconds / this.options.coreCount) * 100;
        cpuKnown = true;
      }
      const sharedHost = attribution.kind === 'shared-host';
      this.options.rings.ring(record.id).push(sharedHost ? null : cpuKnown ? cpuSum : null, sharedHost ? null : memorySum, at);
      this.appendedIds.add(record.id);
      if (!sharedHost && isNotable(record.snapshot)) {
        hostMemory += memorySum;
        hostMemoryKnown = true;
        if (cpuKnown) {
          hostCpu += cpuSum;
          hostCpuKnown = true;
        }
      }
    }
    this.sampledAt = at;
    if (!hostCpuKnown && !hostMemoryKnown) {
      this.options.hostRing.pushGap(at);
      this.hostLatest = null;
      return;
    }
    const cpuPercent = hostCpuKnown ? hostCpu : null;
    const memoryBytes = hostMemoryKnown ? hostMemory : null;
    this.options.hostRing.push(cpuPercent, memoryBytes, at);
    this.hostLatest = { cpuPercent, memoryBytes };
  }

  private resolve(command: string | null): ExecutableResolution {
    if (command === null) {
      return { path: null, resolved: false };
    }
    const cached = this.resolutionCache.get(command);
    if (cached !== undefined) {
      return cached;
    }
    const result = resolveExecutable(command);
    this.resolutionCache.set(command, result);
    return result;
  }

  private buildSeeds(): readonly AdoptedSeed[] {
    const capability = this.options.capabilities();
    const medium = this.medium;
    if (medium === null) {
      return this.slowTasks.map((task) => this.taskSeed(task, capability));
    }
    const approved = new Map<string, { enabled: boolean | null; inferred: boolean }>();
    for (const entry of medium.autostart.approved) {
      approved.set(approvalKey(entry.scope, entry.key, entry.name), decodeApprovedState(entry.bytes));
    }
    const seeds: AdoptedSeed[] = [];
    for (const entry of medium.autostart.runKeys) {
      seeds.push(this.runKeySeed(entry, approved, capability));
    }
    for (const entry of medium.autostart.startupFolders.entries) {
      seeds.push(this.startupFolderSeed(entry, approved, capability));
    }
    for (const service of medium.services) {
      if (service.startType.toLowerCase() === 'automatic') {
        seeds.push(this.serviceSeed(service, capability));
      }
    }
    for (const task of this.slowTasks) {
      seeds.push(this.taskSeed(task, capability));
    }
    if (this.resolutionCache.size > 512) {
      this.resolutionCache.clear();
    }
    return seeds;
  }

  private runKeySeed(
    entry: AutostartSnapshot['runKeys'][number],
    approved: ReadonlyMap<string, { enabled: boolean | null; inferred: boolean }>,
    capability: CapabilityState,
  ): AdoptedSeed {
    const runOnce = entry.key === 'RunOnce' || entry.key === 'RunOnce32';
    const keyKind = APPROVAL_KEY_BY_RUN_KEY[entry.key];
    const target: AutostartTarget | null = keyKind === undefined ? null : { scope: entry.scope, keyKind, entryName: entry.name, taskPath: null };
    const approval = keyKind === undefined ? undefined : approved.get(approvalKey(entry.scope, keyKind, entry.name));
    const elevatedRequired = entry.scope === 'machine';
    const writable = target !== null && (!elevatedRequired || capability.elevated);
    const hasRecord = approval !== undefined && approval.enabled !== null;
    const enabled = runOnce ? true : hasRecord ? (approval?.enabled ?? true) : true;
    const inferred = runOnce ? true : (approval?.inferred ?? true) || !hasRecord;
    const resolution = this.resolve(entry.value);
    return {
      id: autostartIdentityKey(runOnce ? 'run-once-key' : 'run-key', entry.scope, `${entry.key}:${entry.name.toLowerCase()}`),
      source: runOnce ? 'run-once-key' : 'run-key',
      label: entry.name,
      command: entry.value,
      executablePath: resolution.path,
      processPath: resolution.path,
      executableResolved: resolution.resolved,
      provenance: classifyProvenance(resolution.path, null),
      sourceDetail: `${entry.scope === 'machine' ? 'HKLM' : 'HKCU'} ${entry.key}`,
      scope: entry.scope,
      target: writable ? target : null,
      enabled,
      inferred,
      observed: enabled ? 'enabled' : 'disabled',
      observedReason: hasRecord ? null : '系统里没有它的启用记录，按默认「已启用」处理，仅供参考',
      servicePid: null,
      serviceRunning: false,
      serviceImagePath: null,
    };
  }

  private startupFolderSeed(
    entry: StartupFolderEntry,
    approved: ReadonlyMap<string, { enabled: boolean | null; inferred: boolean }>,
    capability: CapabilityState,
  ): AdoptedSeed {
    const keyKind = entry.scope === 'machine' ? 'StartupFolder' : 'StartupFolder';
    const approval = approved.get(approvalKey(entry.scope, keyKind, entry.name));
    const elevatedRequired = entry.scope === 'machine';
    const writable = !elevatedRequired || capability.elevated;
    const hasRecord = approval !== undefined && approval.enabled !== null;
    const enabled = hasRecord ? (approval?.enabled ?? true) : true;
    const target = entry.target ?? entry.path;
    const resolution = this.resolve(target);
    return {
      id: autostartIdentityKey('startup-folder', entry.scope, entry.path.toLowerCase()),
      source: 'startup-folder',
      label: entry.name,
      command: entry.target === null ? entry.path : [entry.target, entry.arguments ?? ''].join(' ').trim(),
      executablePath: resolution.path,
      processPath: resolution.path,
      executableResolved: resolution.resolved,
      provenance: classifyProvenance(resolution.path, null),
      sourceDetail: `${entry.scope === 'machine' ? '公共' : '用户'}启动文件夹`,
      scope: entry.scope,
      target: writable ? { scope: entry.scope, keyKind, entryName: entry.name, taskPath: null } : null,
      enabled,
      inferred: !hasRecord || (approval?.inferred ?? false),
      observed: enabled ? 'enabled' : 'disabled',
      observedReason: hasRecord ? null : '系统里没有它的启用记录，按默认「已启用」处理，仅供参考',
      servicePid: null,
      serviceRunning: false,
      serviceImagePath: null,
    };
  }

  private serviceSeed(service: ServiceRecord, _capability: CapabilityState): AdoptedSeed {
    const resolution = this.resolve(service.imagePath);
    return {
      id: autostartIdentityKey('auto-service', 'machine', service.name.toLowerCase()),
      source: 'auto-service',
      label: service.displayName,
      command: service.imagePath,
      executablePath: resolution.path,
      processPath: resolution.path,
      executableResolved: resolution.resolved,
      provenance: classifyProvenance(resolution.path, null),
      sourceDetail: `自动启动的 Windows 服务（${service.name}）`,
      scope: 'machine',
      target: null,
      enabled: service.startType.toLowerCase() === 'automatic',
      inferred: false,
      observed: service.status.toLowerCase() === 'running' ? 'running' : 'stopped',
      observedReason: '这一版只读取服务状态，不修改它的启动方式',
      servicePid: service.processId,
      serviceRunning: service.status.toLowerCase() === 'running',
      serviceImagePath: service.imagePath,
    };
  }

  private taskSeed(task: ScheduledTaskRecord, capability: CapabilityState): AdoptedSeed {
    const enabled = task.enabled;
    const resolution = this.resolve(task.execute);
    const writable = capability.elevated;
    const target: AutostartTarget | null = writable
      ? { scope: 'machine', keyKind: 'ScheduledTask', entryName: task.taskName, taskPath: task.taskPath }
      : null;
    return {
      id: autostartIdentityKey('logon-task', 'machine', `${task.taskPath}${task.taskName}`.toLowerCase()),
      source: 'logon-task',
      label: `${task.taskPath}${task.taskName}`,
      command: task.execute === null ? null : [task.execute, task.arguments ?? ''].join(' ').trim(),
      executablePath: resolution.path,
      processPath: resolution.path,
      executableResolved: resolution.resolved,
      provenance: classifyProvenance(resolution.path, task.taskPath),
      sourceDetail: task.logonTrigger ? '登录时触发的计划任务' : '开机时触发的计划任务',
      scope: 'machine',
      target,
      enabled,
      inferred: false,
      observed: enabled ? 'enabled' : 'disabled',
      observedReason: '状态直接读自任务计划程序',
      servicePid: null,
      serviceRunning: false,
      serviceImagePath: null,
    };
  }

  private launcherTargets(processPath: string | null): readonly LauncherTarget[] {
    return readLauncherTargets(processPath);
  }

  private capabilitiesFor(seed: AdoptedSeed, attribution: Attribution): CapabilityFlags {
    const elevated = this.options.capabilities().elevated;
    const isService = seed.source === 'auto-service';
    const machineBlocked = seed.scope === 'machine' && !elevated;
    const protectedStop =
      seed.source === 'logon-task' &&
      seed.label.toLowerCase() === this.options.protectedTaskFullName.toLowerCase();
    const running = attribution.pids.length > 0;
    const startSupport =
      seed.source === 'logon-task'
        ? seed.executablePath !== null && seed.executableResolved
          ? { supported: true, reason: null }
          : { supported: false, reason: '没有找到任务的可执行文件' }
        : adoptedStartSupport(seed.executablePath, seed.executableResolved);
    const start = !isService && startSupport.supported && !machineBlocked;
    const stop = !isService && !protectedStop && running && !machineBlocked;
    const startHint = isService
      ? '系统服务保持只读'
      : machineBlocked
        ? '需要已提权的控制器'
        : startSupport.reason;
    const stopHint = isService
      ? '系统服务保持只读'
      : protectedStop
        ? '这是控制器自身的开机任务，停止它会关闭控制台'
        : machineBlocked
          ? '需要已提权的控制器'
          : !running
            ? '当前没有可确认归属的进程'
            : null;
    return {
      enable: seed.target !== null,
      disable: seed.target !== null,
      start,
      stop,
      restart: false,
      readOnly: seed.target === null && !start && !stop,
      elevatedRequired: seed.scope === 'machine',
      startHint,
      stopHint,
    };
  }

  private adoptedSnapshot(seed: AdoptedSeed, target: AttributionTarget, existing: ItemRecord | undefined): ManagedItemSnapshot {
    const attribution = this.index === null ? EMPTY_ATTRIBUTION : attributeProcesses(target, this.index);
    const live: ProcessObservation[] = [];
    for (const pid of attribution.pids) {
      const process = this.index?.get(pid);
      if (process === undefined) {
        continue;
      }
      live.push({
        pid: process.pid,
        name: process.name,
        cpuSeconds: process.cpuSeconds,
        workingSetBytes: process.workingSetBytes,
        startedAtTicks: process.startedAtTicks,
        commandFingerprint: `${process.name}\u0000${process.pid}\u0000${process.startedAtTicks ?? ''}`,
      });
    }
    const pidSet = new Set(attribution.pids);
    const processNames = this.portProcessNames();
    const ports: PortObservation[] = (this.medium?.ports ?? [])
      .filter((port) => pidSet.has(port.pid))
      .map((port) => toPortObservation(port, processNames));

    const gap = this.gaps;
    let observed = seed.observed;
    let reason = seed.observedReason;
    const stale = (seed.source === 'auto-service' && gap.medium) || (seed.source === 'logon-task' && gap.slow);
    if (stale) {
      observed = 'unknown';
      reason = '采集数据已过期，最后一次状态无法确认';
    }
    if (seed.source === 'startup-folder' && seed.target !== null && observed === 'enabled') {
      const processAlive = attribution.pids.length > 0;
      observed = processAlive ? 'running' : 'enabled';
      reason = processAlive ? null : noProcessReason(attribution);
    }
    if (seed.source === 'auto-service' && !stale && attribution.kind === 'unavailable') {
      reason = attribution.detail;
    }
    const observation: ItemObservationState = {
      observed,
      reason,
      lastObservedAt: seed.source === 'logon-task' ? this.options.samplingStats().lastSlowAt : this.options.samplingStats().lastMediumAt,
      stale,
      inferred: seed.inferred,
    };

    const series = this.options.rings.seriesFor(seed.id);
    const snapshot: ManagedItemSnapshot = {
      id: seed.id,
      family: 'adopted',
      source: seed.source,
      provenance: seed.provenance,
      definition: {
        label: seed.label,
        projectId: null,
        command: seed.command,
        executablePath: seed.executablePath,
        executableResolved: seed.executableResolved,
        sourceDetail: seed.sourceDetail,
      },
      capabilities: this.capabilitiesFor(seed, attribution),
      expected: seed.enabled === false ? 'should-stop' : 'should-run',
      observation,
      revision: existing?.snapshot.revision ?? 0,
      processes: live,
      ports,
      attribution: { kind: attribution.kind, detail: attribution.detail },
      autostartTarget: seed.target,
      enabled: seed.enabled,
      sampleCount: series.length,
      service: null,
      identity: null,
      supervision: null,
      templateKey: null,
      outputAvailable: false,
      startWithController: false,
      anomalies: [],
    };
    return snapshot;
  }

  private managedSnapshot(definition: ManagedItemDefinition, existing: ItemRecord | undefined): ManagedItemSnapshot {
    const id = managedIdentityKey(definition.id);
    const gap = this.gaps;
    const service = this.options.serviceState(definition.id) ?? IDLE_SERVICE_STATE;
    let attribution: Attribution;
    if (this.index === null) {
      attribution = EMPTY_ATTRIBUTION;
    } else {
      const scanned = scanDeclaredInstances(
        definition.executablePath,
        definition.args,
        instanceEntriesFromIndex(this.index),
      );
      const tracked = definition.supervision === 'supervised' || service.identity !== null
        ? attributeSupervised(service.identity, this.index)
        : EMPTY_ATTRIBUTION;
      if (definition.supervision === 'supervised' && service.identity !== null) {
        attribution = tracked;
        if (!isEmptyAttribution(attribution)) {
          const extras = scanned.pids.filter((pid) => !attribution.pids.includes(pid));
          if (extras.length > 0) {
            const suffix = `另有 ${extras.length} 个外部启动的实例未被纳入`;
            attribution = {
              ...attribution,
              detail: attribution.detail === null ? suffix : `${attribution.detail}；${suffix}`,
            };
          }
        }
      } else if (!isEmptyAttribution(tracked) || scanned.pids.length > 0) {
        const pids = [...new Set([...tracked.pids, ...scanned.pids])];
        attribution = isEmptyAttribution(tracked)
          ? {
              kind: 'external',
              pids,
              detail: definition.supervision === 'detached' ? '独立监管的实例，不受控制器监督' : '进程由外部启动，不受控制器监督',
            }
          : { kind: 'direct', pids, detail: null };
      } else {
        attribution = EMPTY_ATTRIBUTION;
      }
    }
    const processes: ProcessObservation[] = [];
    for (const pid of attribution.pids) {
      const process = this.index?.get(pid);
      if (process === undefined) {
        continue;
      }
      processes.push({
        pid: process.pid,
        name: process.name,
        cpuSeconds: process.cpuSeconds,
        workingSetBytes: process.workingSetBytes,
        startedAtTicks: process.startedAtTicks,
        commandFingerprint: `${process.name}\u0000${process.pid}\u0000${process.startedAtTicks ?? ''}`,
      });
    }
    const pidSet = new Set(attribution.pids);
    const processNames = this.portProcessNames();
    const ports: PortObservation[] = (this.medium?.ports ?? [])
      .filter((port) => pidSet.has(port.pid))
      .map((port) => toPortObservation(port, processNames));
    const detached = definition.supervision === 'detached';
    const supervision = detached
      ? processes.length > 0
        ? 'running'
        : 'stopped'
      : service.identity !== null && !gap.fast
        ? 'running'
        : service.phase === 'failed'
          ? 'stopped'
          : null;
    const observed: ObservedState = gap.fast
      ? 'unknown'
      : supervision !== null
        ? (supervision as ObservedState)
        : processes.length > 0
          ? 'running'
          : 'stopped';
    const observationReason = gap.fast
      ? '最近一次快速采样已经过期，当前状态无法确认'
      : processes.length > 0
        ? null
        : detached && service.phase === 'failed'
          ? service.reason ?? '独立实例启动失败'
          : service.reason ?? '这一轮没有找到与它对应的进程';
    const observation: ItemObservationState = {
      observed,
      reason: observationReason,
      lastObservedAt: this.options.samplingStats().lastFastAt,
      stale: gap.fast,
      inferred: false,
    };
    const externalRunning = attribution.kind === 'external' && attribution.pids.length > 0;
    const capabilities: CapabilityFlags = detached
      ? {
          enable: false,
          disable: false,
          start: !definition.disabled,
          stop: processes.length > 0,
          restart: !definition.disabled,
          readOnly: definition.disabled && processes.length === 0,
          elevatedRequired: definition.identity === 'elevated',
          startHint: externalRunning ? '已有实例在运行，请先停止它再启动' : null,
          stopHint: processes.length > 0 ? null : '当前没有可确认归属的进程',
        }
      : {
          enable: false,
          disable: false,
          start: !definition.disabled,
          stop: !definition.disabled || externalRunning,
          restart: !definition.disabled && !externalRunning,
          readOnly: definition.disabled && !externalRunning,
          elevatedRequired: definition.identity === 'elevated',
          startHint: externalRunning ? '已有外部启动的实例在运行，请先停止它再启动' : null,
          stopHint: null,
        };
    return {
      id,
      family: 'managed',
      source: 'managed',
      provenance: classifyProvenance(definition.executablePath, null),
      definition: {
        label: definition.label,
        projectId: definition.projectId,
        command: formatCommandLine(definition.executablePath, definition.args),
        executablePath: definition.executablePath,
        executableResolved: isExistingFile(definition.executablePath),
        sourceDetail: definition.workingDirectory,
        args: definition.args,
        environment: definition.environment,
      },
      capabilities,
      expected: expectedFor(definition),
      observation,
      revision: existing?.snapshot.revision ?? 0,
      processes,
      ports,
      attribution: { kind: attribution.kind, detail: attribution.detail },
      autostartTarget: null,
      enabled: null,
      sampleCount: this.options.rings.seriesFor(id).length,
      service,
      identity: definition.identity,
      supervision: definition.supervision,
      templateKey: templateKeyFor(definition.identity, definition.supervision),
      outputAvailable: definition.supervision === 'supervised',
      startWithController: definition.startWithController,
      anomalies: [],
    };
  }

  processesFor(definitionId: string): readonly ProcessObservation[] {
    return this.item(managedIdentityKey(definitionId))?.processes ?? [];
  }

  declaredInstances(executablePath: string, args: readonly string[]): readonly number[] {
    if (this.medium === null) {
      return [];
    }
    return scanDeclaredInstances(executablePath, args, instanceEntriesFromTree(this.medium.processTree)).pids;
  }

  private reconcile(): void {
    const next = new Map<string, ItemRecord>();
    const seeds = this.buildSeeds();
    let changedAny = false;
    for (const seed of seeds) {
      const existing = this.items.get(seed.id);
      const target = this.attributionTargetFor(seed);
      const candidate = this.adoptedSnapshot(seed, target, existing);
      const record = this.commit(seed.id, target, existing, candidate);
      if (record.changed) {
        changedAny = true;
      }
      next.set(seed.id, record.record);
    }
    for (const definition of this.options.config().managed) {
      const id = managedIdentityKey(definition.id);
      const existing = this.items.get(id);
      const candidate = this.managedSnapshot(definition, existing);
      const record = this.commit(id, null, existing, candidate);
      if (record.changed) {
        changedAny = true;
      }
      next.set(id, record.record);
    }
    for (const id of this.items.keys()) {
      if (!next.has(id)) {
        this.removedIds.add(id);
        this.options.rings.drop(id);
      }
    }
    if (this.removedIds.size > 0 || changedAny) {
      this.revision += 1;
    }
    this.items = next;
    this.invalidate();
  }

  private attributionTargetFor(seed: AdoptedSeed): AttributionTarget {
    return {
      source: seed.source,
      processPath: seed.processPath,
      commandLine: seed.command,
      launcherTargets: this.launcherTargets(seed.processPath),
      servicePid: seed.servicePid,
      serviceRunning: seed.serviceRunning,
      serviceImagePath: seed.serviceImagePath,
    };
  }

  private commit(id: string, target: AttributionTarget | null, existing: ItemRecord | undefined, candidate: ManagedItemSnapshot): { record: ItemRecord; changed: boolean } {
    const stable = (value: ManagedItemSnapshot): string =>
      JSON.stringify({
        ...value,
        revision: 0,
        sampleCount: 0,
        observation: { ...value.observation, lastObservedAt: 0 },
        processes: value.processes.map((process) => ({
          pid: process.pid,
          name: process.name,
          startedAtTicks: process.startedAtTicks,
          commandFingerprint: process.commandFingerprint,
        })),
      });
    const changed = existing === undefined || stable(existing.snapshot) !== stable(candidate);
    const revision = changed ? (existing?.snapshot.revision ?? 0) + 1 : (existing?.snapshot.revision ?? 0);
    if (changed) {
      this.changedIds.add(id);
    }
    return { record: { id, target, snapshot: { ...candidate, revision } }, changed };
  }

  private portProcessNames(): ReadonlyMap<number, string> {
    const names = new Map<number, string>();
    for (const entry of this.medium?.processTree ?? []) {
      if (entry.name !== null && entry.name.length > 0) {
        names.set(entry.pid, entry.name);
      }
    }
    return names;
  }

  private invalidate(): void {
    this.snapshotCache = null;
  }

  snapshot(view: SnapshotView = 'notable'): ControllerSnapshot {
    if (this.snapshotCache !== null && this.snapshotCache.view === view) {
      return this.snapshotCache;
    }
    const rendered = [...this.items.values()]
      .map((record) => record.snapshot)
      .filter((item) => view === 'all' || isNotable(item))
      .sort((left, right) => left.definition.label.localeCompare(right.definition.label));
    const ports: PortObservation[] = (this.medium?.ports ?? []).map((entry) => toPortObservation(entry, this.portProcessNames()));
    const anomalies = this.deriveAnomalies();
    const annotated = rendered.map((item) => {
      const own = anomalies.anomalies.filter((entry) => entry.id === item.id);
      return own.length === 0 ? item : { ...item, anomalies: own };
    });
    const snapshot: ControllerSnapshot = {
      generatedAt: Date.now(),
      revision: this.revision,
      view,
      totalItems: this.items.size,
      health: this.health(),
      host: {
        cpuPercent: this.hostLatest?.cpuPercent ?? null,
        memoryBytes: this.hostLatest?.memoryBytes ?? null,
        series: this.options.hostRing.series(),
      },
      items: annotated,
      ports,
      anomalies: anomalies.anomalies,
      checks: anomalies.checks,
    };
    if (view === 'notable') {
      this.snapshotCache = snapshot;
    }
    return snapshot;
  }

  private deriveAnomalies(): { anomalies: readonly AnomalyEntry[]; checks: readonly AnomalyCheck[] } {
    const items = [...this.items.values()].map((record) => record.snapshot);
    const anomalies: AnomalyEntry[] = [];
    const now = Date.now();
    for (const item of items) {
      if (item.family !== 'managed') {
        continue;
      }
      const service = item.service;
      if (service !== null && (service.phase === 'failed' || (service.phase === 'exited' && service.endedBy === 'unexpected'))) {
        anomalies.push({
          id: item.id,
          label: item.definition.label,
          kind: 'startup-failed',
          detail: startupFailureDetail(service),
          port: null,
        });
        continue;
      }
      if (item.supervision === 'detached') {
        continue;
      }
      if (item.expected === 'should-run' && item.observation.observed === 'stopped' && !item.observation.stale) {
        const exit = service?.exit ?? null;
        anomalies.push({
          id: item.id,
          label: item.definition.label,
          kind: 'expected-running-but-stopped',
          detail: exit === null ? '期望运行，但当前没有存活进程' : `已停止 ${formatElapsed(now - exit.at)}`,
          port: null,
        });
        continue;
      }
      if (
        item.expected === 'should-run' &&
        service !== null &&
        service.identity !== null &&
        item.processes.length === 0 &&
        !item.observation.stale
      ) {
        anomalies.push({
          id: item.id,
          label: item.definition.label,
          kind: 'attributed-process-gone',
          detail: `子进程（进程号 ${service.identity.pid}）仍在运行，但本轮没有进程归入该条目`,
          port: null,
        });
      }
    }
    anomalies.push(...this.derivePortAnomalies(items));
    const health = this.health();
    if (health.status !== 'ok') {
      anomalies.push({
        id: 'controller',
        label: '控制器',
        kind: 'collection-degraded',
        detail: degradationDetail(health),
        port: null,
      });
    }
    return { anomalies, checks: this.deriveChecks(items, anomalies) };
  }

  private deriveChecks(items: readonly ManagedItemSnapshot[], anomalies: readonly AnomalyEntry[]): readonly AnomalyCheck[] {
    const expectsRun = items.filter((item) => item.expected === 'should-run' && item.supervision !== 'detached');
    const hasSupervised = items.some((item) => item.family === 'managed' && item.supervision === 'supervised' && item.service?.identity != null);
    const unknown: Readonly<Record<AnomalyKind, boolean>> = {
      'startup-failed': false,
      'expected-running-but-stopped': this.gaps.fast
        ? expectsRun.length > 0
        : expectsRun.some((item) => item.observation.stale),
      'attributed-process-gone': hasSupervised && (this.gaps.fast || this.gaps.medium || this.index === null),
      'port-conflict': this.medium === null || this.gaps.medium,
      'collection-degraded': false,
    };
    return CHECKS.map((check) => {
      const count = anomalies.filter((entry) => entry.kind === check.kind).length;
      const result: AnomalyCheck['result'] = unknown[check.kind] ? 'unknown' : count > 0 ? 'firing' : 'clear';
      return { kind: check.kind, label: check.label, description: check.description, count, result };
    });
  }

  private isSystemOwnedPort(pid: number, claims: readonly ManagedItemSnapshot[]): boolean {
    if (pid <= 4) {
      return true;
    }
    const name = this.index?.get(pid)?.name.toLowerCase() ?? '';
    if (name === 'system' || name === 'idle' || name === 'registry' || name === 'secure system' || name === 'memcompression') {
      return true;
    }
    return claims.length > 0 && claims.every((item) => item.provenance === 'microsoft');
  }

  private derivePortAnomalies(items: readonly ManagedItemSnapshot[]): readonly AnomalyEntry[] {
    const anomalies: AnomalyEntry[] = [];
    const claimsByPid = new Map<number, ManagedItemSnapshot[]>();
    for (const item of items) {
      for (const process of item.processes) {
        const bucket = claimsByPid.get(process.pid);
        if (bucket === undefined) {
          claimsByPid.set(process.pid, [item]);
        } else if (!bucket.includes(item)) {
          bucket.push(item);
        }
      }
    }
    for (const [port, owners] of this.portOwners) {
      const ownerPids = [...new Set(owners)].filter((pid) => {
        const claims = claimsByPid.get(pid) ?? [];
        return !this.isSystemOwnedPort(pid, claims);
      });
      if (ownerPids.length < 2) {
        continue;
      }
      const claimants = new Map<ManagedItemSnapshot, number[]>();
      for (const pid of ownerPids) {
        for (const item of claimsByPid.get(pid) ?? []) {
          const pids = claimants.get(item);
          if (pids === undefined) {
            claimants.set(item, [pid]);
          } else if (!pids.includes(pid)) {
            pids.push(pid);
          }
        }
      }
      if (claimants.size < 2) {
        continue;
      }
      const conflictPids = ownerPids.filter((pid) => (claimsByPid.get(pid) ?? []).some((item) => claimants.has(item)));
      if (conflictPids.length < 2) {
        continue;
      }
      const labels = [...claimants.keys()].map((item) => item.definition.label);
      anomalies.push({
        id: `port:${port}`,
        label: `端口 ${port}`,
        kind: 'port-conflict',
        detail: `端口 ${port} 被 ${conflictPids.length} 个不同进程占用（${labels.join('、')}）`,
        port,
      });
    }
    return anomalies;
  }

  buildFrames(): readonly IncrementalFrame[] {
    const freshSamples: ItemSampleAppend[] = [];
    for (const id of this.appendedIds) {
      const record = this.items.get(id);
      if (record === undefined) {
        continue;
      }
      const since = this.emittedAt.get(id) ?? 0;
      const fresh = this.options.rings.seriesFor(id).filter((point) => point.t > since);
      if (fresh.length === 0) {
        continue;
      }
      const last = fresh[fresh.length - 1];
      if (last !== undefined) {
        this.emittedAt.set(id, last.t);
      }
      freshSamples.push({ id, points: fresh });
    }
    const freshHost = this.options.hostRing.series().filter((point) => point.t > this.hostEmittedAt);
    let host: HostSeriesAppend | null = null;
    if (freshHost.length > 0) {
      const lastHost = freshHost[freshHost.length - 1];
      if (lastHost !== undefined) {
        this.hostEmittedAt = lastHost.t;
      }
      host = {
        cpuPercent: this.hostLatest?.cpuPercent ?? null,
        memoryBytes: this.hostLatest?.memoryBytes ?? null,
        points: freshHost,
      };
    }
    const processNames = this.portProcessNames();
    const portsFrame: readonly PortObservation[] | null = this.portsChanged
      ? (this.medium?.ports ?? []).map((entry) => toPortObservation(entry, processNames))
      : null;
    const derived = this.deriveAnomalies();
    const anomalyKey = JSON.stringify({ anomalies: derived.anomalies, checks: derived.checks });
    const anomalyChanged = anomalyKey !== this.lastAnomalyKey;
    this.lastAnomalyKey = anomalyKey;
    const frames = (['notable', 'all'] as const).map((view) => {
      const changed: ManagedItemSnapshot[] = [];
      for (const id of this.changedIds) {
        const record = this.items.get(id);
        if (record !== undefined && (view === 'all' || isNotable(record.snapshot))) {
          changed.push(record.snapshot);
        }
      }
      const samples = freshSamples.filter((sample) => {
        const record = this.items.get(sample.id);
        return record !== undefined && (view === 'all' || isNotable(record.snapshot));
      });
      const removed = [...this.removedIds];
      if (view === 'notable') {
        for (const id of this.changedIds) {
          const record = this.items.get(id);
          if (record !== undefined && !isNotable(record.snapshot) && !removed.includes(id)) {
            removed.push(id);
          }
        }
      }
      return {
        generatedAt: Date.now(),
        revision: this.revision,
        view,
        changed,
        removed,
        samples,
        host,
        ports: portsFrame,
        health: this.health(),
        anomalies: derived.anomalies,
        checks: derived.checks,
        anomalyChanged,
      };
    });
    this.changedIds.clear();
    this.removedIds.clear();
    this.appendedIds.clear();
    this.portsChanged = false;
    return frames;
  }

  health(): HealthSnapshot {
    const host = this.options.hostHealth();
    const stats = this.options.samplingStats();
    const capability = this.options.capabilities();
    const boot = this.options.bootStatus();
    const failures = stats.fastFailures + stats.mediumFailures + stats.slowFailures;
    const failing = host.status === 'failed' || (failures > 0 && this.gaps.fast && this.gaps.medium);
    const degraded = this.gaps.fast || this.gaps.medium || this.gaps.slow || host.status !== 'ready' || boot.anomalous;
    const status: HealthSnapshot['status'] = failing ? 'failing' : degraded ? 'degraded' : 'ok';
    return {
      status,
      hostStatus: host.status,
      hostPid: host.pid,
      hostRestarts: host.restarts,
      samplingCycles: stats.fastCycles,
      lastFastSampleAt: stats.lastFastAt,
      lastMediumSampleAt: stats.lastMediumAt,
      lastSlowSampleAt: stats.lastSlowAt,
      lastError: stats.lastFailure ?? host.lastError,
      capabilities: {
        elevated: capability.elevated,
        user: capability.user,
        writableScopes: capability.elevated ? ['current-user', 'machine'] : ['current-user'],
      },
      boot,
      reaping: this.options.reapingHealth(),
      gaps: { ...this.gaps },
    };
  }

  item(id: string): ManagedItemSnapshot | null {
    return this.items.get(id)?.snapshot ?? null;
  }

  itemExists(id: string): boolean {
    return this.items.has(id);
  }

  allItems(): readonly ManagedItemSnapshot[] {
    return [...this.items.values()].map((record) => record.snapshot);
  }

  seriesFor(id: string): ReturnType<SampleRingRegistry['seriesFor']> {
    return this.options.rings.seriesFor(id);
  }

  markObservationChanged(id: string): void {
    const existing = this.items.get(id);
    if (existing === undefined) {
      return;
    }
    this.items.set(id, { id, target: existing.target, snapshot: { ...existing.snapshot, revision: existing.snapshot.revision + 1 } });
    this.changedIds.add(id);
    this.revision += 1;
    this.invalidate();
  }
}

function toPortObservation(entry: PortEntry, processNames: ReadonlyMap<number, string>): PortObservation {
  return {
    port: entry.port,
    address: entry.address,
    pid: entry.pid,
    protocol: entry.protocol,
    processName: processNames.get(entry.pid) ?? null,
  };
}

