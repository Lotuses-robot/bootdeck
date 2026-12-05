import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigStore, defaultConfigPath } from '../config/store.ts';
import { defaultBootRecordPath, readBootRecord, type BootInstallRecord } from '../config/bootRecord.ts';
import { ConfigError, PortInUseError } from '../util/errors.ts';
import { createConsoleLogger, parseLogLevel, type Logger } from '../util/log.ts';
import { createPowerShellHost, resolveDefaultPwshPath, type CapabilitiesProbe, type HostClient } from '../host/client.ts';
import { createProcessAdapter, createListenerAdapter } from '../collect/adapters/fast.ts';
import { createServiceAdapter, createProcessTreeAdapter, createPortMapAdapter, createAutostartAdapter } from '../collect/adapters/medium.ts';
import { createScheduledTaskAdapter } from '../collect/adapters/slow.ts';
import { Sampler, type SamplerEvent } from '../collect/sampler.ts';
import { StateModel } from '../model/state.ts';
import { SampleRingRegistry, SampleRing } from '../model/ring.ts';
import { ExecutionLayer, supportsAdoption } from '../execute/adoption.ts';
import { createChildProcessReaper, type ChildProcessReaper } from '../execute/reaping.ts';
import { ManagedSupervisor, launchTargetFor, baseEnvironmentFrom, type ManagementResult } from '../execute/supervisor.ts';
import { AdoptedProcessControl } from '../execute/adopted.ts';
import { OutputRingRegistry } from '../model/output.ts';
import { definitionFromInput, resolveManagedInput, resolvedCommandFor } from '../config/managed.ts';
import { createApiServer, type ApiServer } from '../api/server.ts';
import { BOOT_TASK, BOOT_TASK_FULL_NAME, probeBootStatus, type BootInstallState } from './bootStatus.ts';
import { probePort } from './portGuard.ts';
import type { JsonObject, JsonValue } from '../util/json.ts';
import type { BootSnapshot, ControllerSnapshot } from '../model/types.ts';

const BUILD_IDENTIFIER = '0.1.0-skeleton';
const BOOT_REFRESH_INTERVAL_MS = 60000;

const BOOT_RECORD_MISSING: BootInstallState = {
  installId: null,
  taskXmlHash: null,
  taskPath: BOOT_TASK.taskPath,
  taskName: BOOT_TASK.taskName,
  controllerPath: null,
  launchExecutable: null,
  launchArguments: null,
};

export interface RunningController {
  readonly api: ApiServer;
  readonly host: HostClient;
  readonly sampler: Sampler;
  readonly reaper: ChildProcessReaper;
  readonly boot: BootSnapshot;
  shutdown(): Promise<void>;
}

export interface StartupOverrides {
  readonly configPath?: string;
  readonly publicDir?: string;
  readonly bootRecordPath?: string;
  readonly env?: NodeJS.ProcessEnv;
}

function moduleDirectory(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function projectRoot(): string {
  return resolve(moduleDirectory(), '..', '..');
}

async function loadBootInstallState(filePath: string, logger: Logger): Promise<BootInstallState> {
  let record: BootInstallRecord | null = null;
  try {
    record = await readBootRecord(filePath);
  } catch (error) {
    logger.warn('Boot registration record could not be read', {
      path: filePath,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (record === null) {
    return BOOT_RECORD_MISSING;
  }
  return {
    installId: record.installId,
    taskXmlHash: record.taskXmlHash,
    taskPath: record.taskPath,
    taskName: record.taskName,
    controllerPath: record.controllerPath,
    launchExecutable: record.launchExecutable ?? null,
    launchArguments: record.launchArguments ?? null,
  };
}

export async function startController(overrides: StartupOverrides = {}): Promise<RunningController> {
  const env = overrides.env ?? process.env;
  const logger: Logger = createConsoleLogger(parseLogLevel(env['SC_LOG_LEVEL']));

  const configPath = overrides.configPath ?? defaultConfigPath(env['LOCALAPPDATA']);
  const store = new ConfigStore({ filePath: configPath, logger });
  const loaded = await store.load();
  const settings = loaded.config.settings;
  const runtimeLogger = createConsoleLogger(parseLogLevel(env['SC_LOG_LEVEL'] ?? settings.logLevel));
  runtimeLogger.info('Startup Controller starting', { configPath, created: loaded.created });

  const currentProcessPath = process.execPath;
  const scriptEntry = parseControllerEntryArgument(process.argv);
  const controllerEntryPath = scriptEntry ?? currentProcessPath;

  const bootRecordPath = overrides.bootRecordPath ?? defaultBootRecordPath(env['LOCALAPPDATA']);

  const portProbe = await probePort(settings.bindHost, settings.apiPort);
  if (portProbe.bound) {
    throw new PortInUseError(settings.bindHost, settings.apiPort);
  }

  let capabilities: CapabilitiesProbe;
  let host: HostClient;
  let pwshPath: string;
  try {
    pwshPath = resolveDefaultPwshPath(env);
    const scriptPath = join(moduleDirectory(), '..', 'host', 'scripts', 'Start.ps1');
    host = createPowerShellHost({
      pwshPath,
      scriptPath,
      requestTimeoutMs: settings.hostRequestTimeoutMs,
      restartBudget: settings.hostRestartBudget,
      logger: runtimeLogger,
    });
    const started = await host.start();
    runtimeLogger.info('PowerShell host started', { pid: started.pid, pwshPath });
    capabilities = await host.refreshCapabilities();
    const token = await host.probeToken();
    runtimeLogger.info('Capability probe complete', {
      user: token.user,
      elevated: token.elevated,
      integrity: token.integrityLevel,
    });
    capabilities = {
      ...capabilities,
      user: token.user,
      elevated: token.elevated,
    };
  } catch (error) {
    runtimeLogger.error('Controller cannot start without the PowerShell host', {
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  const reaper = createChildProcessReaper({
    enabled: true,
    pwshPath,
    logger: runtimeLogger,
  });
  await reaper.warmUp();

  let capabilityState = { elevated: capabilities.elevated, user: capabilities.user };
  const bootState: { current: BootSnapshot } = { current: emptyBootSnapshot(controllerEntryPath) };
  const refreshBoot = async (): Promise<void> => {
    const installState = await loadBootInstallState(bootRecordPath, runtimeLogger);
    bootState.current = await probeBootStatus({
      host,
      logger: runtimeLogger,
      target: BOOT_TASK,
      readInstallState: async () => installState,
      controllerEntryPath,
    });
  };
  await refreshBoot();

  const rings = new SampleRingRegistry({ capacity: settings.ringCapacity, downsampleFactor: settings.ringDownsampleFactor });
  const hostRing = new SampleRing({ capacity: settings.ringCapacity, downsampleFactor: settings.ringDownsampleFactor });
  const hostHealth = (): { status: string; pid: number | null; restarts: number; lastError: string | null } => host.health();
  const samplerRef: { current: Sampler | null } = { current: null };
  const statsView = () => {
    if (samplerRef.current === null) {
      return {
        lastFastAt: null,
        lastMediumAt: null,
        lastSlowAt: null,
        fastFailures: 0,
        mediumFailures: 0,
        slowFailures: 0,
        lastFailure: null,
        fastCycles: 0,
      };
    }
    const stats = samplerRef.current.getStats();
    return {
      lastFastAt: stats.lastFastAt,
      lastMediumAt: stats.lastMediumAt,
      lastSlowAt: stats.lastSlowAt,
      fastFailures: stats.fastFailures,
      mediumFailures: stats.mediumFailures,
      slowFailures: stats.slowFailures,
      lastFailure: stats.lastFailure,
      fastCycles: stats.fastCycles,
    };
  };

  const model = new StateModel({
    config: () => store.config,
    capabilities: () => capabilityState,
    rings,
    hostRing,
    hostHealth,
    samplingStats: statsView,
    bootStatus: () => bootState.current,
    reapingHealth: () => reaper.health,
    serviceState: (definitionId) => supervisorRef.current?.stateFor(definitionId) ?? null,
    coreCount: cpus().length,
    protectedTaskFullName: BOOT_TASK_FULL_NAME,
  });

  const outputRings = new OutputRingRegistry({ capacity: settings.outputLineCapacity });
  const supervisorRef: { current: ManagedSupervisor | null } = { current: null };
  const managedEndpointFor = (definitionId: string): string => managedIdentityKey(definitionId);

  const execution = new ExecutionLayer(host, runtimeLogger);
  const supervisor = new ManagedSupervisor({
    host,
    rings: outputRings,
    logger: runtimeLogger,
    conduitScriptPath: join(moduleDirectory(), '..', 'host', 'scripts', 'Conduit.ps1'),
    startTimeoutMs: settings.hostRequestTimeoutMs,
    gracefulStopMs: settings.gracefulStopTimeoutMs,
    forceStopMs: 5000,
    lastLines: 20,
    baseEnvironment: baseEnvironmentFrom(env),
    findInstances: async (spec) => {
      const sampler = samplerRef.current;
      if (sampler !== null && sampler.running) {
        await sampler.resampleMedium();
      }
      return model.declaredInstances(spec.application, spec.arguments);
    },
    detachedProcesses: (definitionId) => model.processesFor(definitionId),
    supervisionOf: (definitionId) =>
      store.config.managed.find((entry) => entry.id === definitionId)?.supervision ?? null,
    onEvent: (event) => {
      const kind = event.kind === 'failed' || event.kind === 'exited' ? 'warn' : 'info';
      runtimeLogger[kind]('Service event', {
        id: event.id,
        kind: event.kind,
        exitCode: event.exitCode,
        detail: event.detail,
      });
      model.markObservationChanged(managedEndpointFor(event.id));
      scheduleBroadcastRef.current?.();
    },
    onChanged: (definitionId) => {
      model.markObservationChanged(managedEndpointFor(definitionId));
      scheduleBroadcastRef.current?.();
    },
  });
  supervisorRef.current = supervisor;
  const adoptedControl = new AdoptedProcessControl({
    host,
    logger: runtimeLogger,
    conduitScriptPath: join(moduleDirectory(), '..', 'host', 'scripts', 'Conduit.ps1'),
    startTimeoutMs: settings.hostRequestTimeoutMs,
    baseEnvironment: baseEnvironmentFrom(env),
  });
  const watchers: { ports: readonly number[] } = { ports: [] };

  const sampler = new Sampler({
    host,
    logger: runtimeLogger,
    fastAdapters: [createProcessAdapter(), createListenerAdapter()],
    mediumAdapters: [createServiceAdapter(), createProcessTreeAdapter(), createPortMapAdapter(), createAutostartAdapter()],
    slowAdapters: [createScheduledTaskAdapter()],
    intervals: {
      fastIdleMs: settings.fastIntervalIdleMs,
      fastActiveMs: settings.fastIntervalActiveMs,
      mediumMs: settings.mediumIntervalMs,
      slowMs: settings.slowIntervalMs,
    },
    watchedPorts: () => watchers.ports,
  });
  samplerRef.current = sampler;

  let pendingBroadcast: NodeJS.Timeout | null = null;
  let api: ApiServer | null = null;
  const scheduleBroadcastRef: { current: (() => void) | null } = { current: null };
  const scheduleBroadcast = (): void => {
    if (pendingBroadcast !== null) {
      return;
    }
    pendingBroadcast = setTimeout(() => {
      pendingBroadcast = null;
      if (api === null) {
        return;
      }
      const frames = model.buildFrames().filter(
        (frame) =>
          frame.changed.length > 0 ||
          frame.removed.length > 0 ||
          frame.samples.length > 0 ||
          frame.host !== null ||
          frame.ports !== null ||
          frame.anomalyChanged,
      );
      if (frames.length > 0) {
        api.broadcast(frames);
      }
    }, 50);
    pendingBroadcast.unref();
  };
  scheduleBroadcastRef.current = scheduleBroadcast;
  sampler.on((event: SamplerEvent) => {
    if (event.kind === 'fast') {
      model.ingestFast(event.sample);
      watchers.ports = deriveWatchedPorts();
    } else if (event.kind === 'medium') {
      model.ingestMedium(event.sample);
      watchers.ports = deriveWatchedPorts();
    } else if (event.kind === 'slow') {
      model.ingestSlow(event.sample.tasks);
    } else {
      model.recordGap(event.tier, event.at);
    }
    scheduleBroadcast();
  });

  await sampler.start();
  const snapshot = model.snapshot('notable');
  runtimeLogger.info('First snapshot assembled', { items: snapshot.items.length, total: snapshot.totalItems });

  const publicDir = overrides.publicDir ?? join(projectRoot(), 'public');
  api = createApiServer({
    host: settings.bindHost,
    port: settings.apiPort,
    token: loaded.config.token,
    logger: runtimeLogger,
    publicDir,
    snapshot: (view) => model.snapshot(view),
    series: (id) => model.seriesFor(id),
    enableAutostart: async (id, enabled, confirm) => {
      const item = model.item(id);
      if (item === null) {
        return { accepted: false, detail: `找不到标识为 ${id} 的条目`, code: 'not_found' };
      }
      if (!supportsAdoption(item.source)) {
        return { accepted: false, detail: '这一版不支持修改该来源的自启状态', code: 'not_supported' };
      }
      if (item.autostartTarget === null) {
        return { accepted: false, detail: '当前权限不足以写入这一项', code: 'insufficient_privilege' };
      }
      if (item.provenance === 'microsoft' && !confirm) {
        return {
          accepted: false,
          detail: `${item.definition.label} 是微软自带的条目；请带上 "confirm": true 重新提交以确认修改`,
          code: 'confirmation_required',
        };
      }
      const alreadyRunning = item.processes.length > 0;
      if (!enabled && alreadyRunning) {
        return {
          accepted: false,
          detail: `拒绝停用 ${item.definition.label}：它的进程仍在运行，停用后它会脱离监管继续运行到下次登录`,
          code: 'already_running',
        };
      }
      const outcome = await execution.setAutostartEnabled({
        scope: item.autostartTarget.scope,
        keyKind: item.autostartTarget.keyKind,
        entryName: item.autostartTarget.entryName,
        taskPath: item.autostartTarget.taskPath,
        enabled,
      });
      if (outcome.accepted) {
        model.markObservationChanged(id);
        if (sampler.running) {
          if (item.source === 'logon-task') {
            await sampler.resampleSlow();
          } else {
            await sampler.resampleMedium();
          }
        }
        return {
          accepted: true,
          detail: item.provenance === 'microsoft' ? `${outcome.detail}（微软自带条目，已确认）` : outcome.detail,
        };
      }
      return { accepted: false, detail: outcome.detail, code: outcome.code };
    },
    itemProcessAction: async (itemId, action, confirm) => {
      const item = model.item(itemId);
      const managedExternal =
        item !== null && item.family === 'managed' && item.supervision !== 'detached' && item.attribution.kind === 'external';
      if (item === null || (item.family !== 'adopted' && !managedExternal)) {
        return { status: 404, body: { ok: false, errors: [`找不到支持直接进程操作、标识为 ${itemId} 的条目`] } };
      }
      if (managedExternal && action !== 'stop') {
        return {
          status: 409,
          body: { ok: false, code: 'capability_denied', errors: ['托管服务的启动走托管接口，外部实例请先停止'] },
        };
      }
      if (action === 'start') {
        if (!item.capabilities.start) {
          return {
            status: 409,
            body: { ok: false, code: 'capability_denied', errors: [item.capabilities.startHint ?? '这一项不能从控制器启动'] },
          };
        }
        if (item.processes.length > 0 || item.observation.observed === 'running') {
          return {
            status: 409,
            body: { ok: false, code: 'already_running', errors: [`${item.definition.label} 已有正在运行的进程`] },
          };
        }
        const result = await adoptedControl.start(item);
        if (result.accepted || result.pids.length > 0) {
          model.markObservationChanged(itemId);
          scheduleBroadcast();
        }
        return { status: result.accepted ? 202 : 409, body: JSON.parse(JSON.stringify({ result })) as JsonObject };
      }
      if (!item.capabilities.stop) {
        return {
          status: 409,
          body: { ok: false, code: 'capability_denied', errors: [item.capabilities.stopHint ?? '这一项不能从控制器停止'] },
        };
      }
      const pids = item.processes.map((process) => process.pid);
      if (!confirm) {
        return {
          status: 428,
          body: JSON.parse(
            JSON.stringify({
              confirmationRequired: true,
              itemId,
              label: item.definition.label,
              pids,
              errors: [`停止 ${item.definition.label} 会终止进程 ${pids.join(', ')}；请带上 "confirm": true 重新提交`],
            }),
          ) as JsonObject,
        };
      }
      const result = await adoptedControl.stop(item);
      if (result.accepted || result.pids.length > 0) {
        model.markObservationChanged(itemId);
        scheduleBroadcast();
      }
      return { status: result.accepted ? 202 : 409, body: JSON.parse(JSON.stringify({ result })) as JsonObject };
    },
    onSubscriberCountChange: (count) => {
      sampler.setSubscriberCount(count);
      runtimeLogger.debug('Subscriber count changed', { count });
    },
    output: (itemId, cursor) => {
      const definitionId = managedDefinitionId(itemId);
      if (definitionId === null) {
        return null;
      }
      const definition = store.config.managed.find((entry) => entry.id === definitionId);
      if (definition === undefined) {
        return null;
      }
      if (definition.supervision === 'detached') {
        return { id: itemId, lines: [], cursor: 0, dropped: 0, capacity: 0 };
      }
      if (!outputRings.has(definitionId)) {
        return { id: itemId, lines: [], cursor: 0, dropped: 0, capacity: settings.outputLineCapacity };
      }
      const page = outputRings.ring(definitionId).page(cursor);
      return { ...page, id: itemId };
    },
    previewManaged: (raw, mode) => {
      const resolved = resolveManagedInput(raw, store.config.managed, mode);
      if (resolved.input === null) {
        return { accepted: false, command: null, errors: resolved.errors };
      }
      const definition = definitionFromInput(resolved.input);
      const command = resolvedCommandFor(definition);
      return { accepted: true, command, errors: [] };
    },
    createManaged: async (request) => {
      const resolved = resolveManagedInput(request.raw, store.config.managed, 'create');
      if (resolved.input === null) {
        return { status: 422, body: { ok: false, errors: [...resolved.errors], command: null } };
      }
      const definition = definitionFromInput(resolved.input);
      const command = resolvedCommandFor(definition);
      if (!request.confirm) {
        return {
          status: 428,
          body: {
            ok: false,
            confirmationRequired: true,
            command: JSON.parse(JSON.stringify(command)) as JsonValue,
            errors: ['请带上 "confirm": true 重新提交以保存这条定义；当前尚未写入任何内容'],
          },
        };
      }
      await store.updateManaged([...store.config.managed, definition]);
      model.markObservationChanged(managedIdentityKey(definition.id));
      outputRings.drop(definition.id);
      scheduleBroadcast();      runtimeLogger.info('Managed service definition created', { id: definition.id, command: command.commandLine });
      return { status: 201, body: { ok: true, item: JSON.parse(JSON.stringify(definition)) as JsonValue, command: JSON.parse(JSON.stringify(command)) as JsonValue } };
    },
    updateManaged: async (raw, confirm) => {
      const resolved = resolveManagedInput(raw, store.config.managed, 'update');
      if (resolved.input === null) {
        return { status: 422, body: { ok: false, errors: [...resolved.errors], command: null } };
      }
      const definition = definitionFromInput(resolved.input);
      const command = resolvedCommandFor(definition);
      if (!confirm) {
        return {
          status: 428,
          body: {
            ok: false,
            confirmationRequired: true,
            command: JSON.parse(JSON.stringify(command)) as JsonValue,
            errors: ['请带上 "confirm": true 重新提交以保存这次修改；当前尚未写入任何内容'],
          },
        };
      }
      const previous = store.config.managed.find((entry) => entry.id === definition.id);
      const launchChanged =
        previous !== undefined &&
        (previous.executablePath !== definition.executablePath ||
          previous.workingDirectory !== definition.workingDirectory ||
          previous.identity !== definition.identity ||
          previous.supervision !== definition.supervision ||
          JSON.stringify(previous.args) !== JSON.stringify(definition.args) ||
          JSON.stringify(previous.environment) !== JSON.stringify(definition.environment));
      const snapshot = model.item(managedIdentityKey(definition.id));
      const attributedRunning = snapshot !== null && snapshot.processes.length > 0;
      const stopRunning =
        launchChanged &&
        (supervisor.isRunning(definition.id) || (previous?.supervision === 'detached' && attributedRunning));
      if (stopRunning) {
        const stopped = await supervisor.stop(definition.id);
        if (!stopped.ok && stopped.code !== 'not_running') {
          return {
            status: 409,
            body: {
              ok: false,
              errors: [`修改定义前未能停止正在运行的实例：${stopped.detail}`],
              command: JSON.parse(JSON.stringify(command)) as JsonValue,
            },
          };
        }
      }
      const next = store.config.managed.map((entry) => (entry.id === definition.id ? definition : entry));
      await store.updateManaged(next);
      if (definition.supervision === 'detached') {
        outputRings.drop(definition.id);
      }
      model.markObservationChanged(managedIdentityKey(definition.id));
      scheduleBroadcast();
      runtimeLogger.info('Managed service definition updated', { id: definition.id, command: command.commandLine, stopped: stopRunning });
      return { status: 200, body: { ok: true, item: JSON.parse(JSON.stringify(definition)) as JsonValue, command: JSON.parse(JSON.stringify(command)) as JsonValue, stopped: stopRunning } };
    },
    deleteManaged: async (itemId, confirm) => {
      const definitionId = managedDefinitionId(itemId);
      const definition = definitionId === null ? undefined : store.config.managed.find((entry) => entry.id === definitionId);
      if (definition === undefined) {
        return { status: 404, body: { ok: false, errors: [`找不到标识为 ${itemId} 的托管服务`] } };
      }
      const snapshot = model.item(managedIdentityKey(definition.id));
      const running =
        supervisor.isRunning(definition.id) ||
        (definition.supervision === 'detached' && snapshot !== null && snapshot.processes.length > 0);
      if (!confirm) {
        return {
          status: 428,
          body: {
            ok: false,
            confirmationRequired: true,
            running,
            errors: running
              ? [`${definition.label} 正在运行；删除会先停止运行中的实例。请带上 "confirm": true 重新提交以继续`]
              : ['请带上 "confirm": true 重新提交以删除这条定义'],
          },
        };
      }
      let stopped = false;
      if (running) {
        const stop = await supervisor.stop(definition.id);
        stopped = stop.ok;
        if (!stop.ok && stop.code !== 'not_running') {
          return { status: 409, body: { ok: false, running: true, errors: [`未能停止正在运行的实例：${stop.detail}`] } };
        }
      }
      await store.updateManaged(store.config.managed.filter((entry) => entry.id !== definition.id));
      supervisor.forget(definition.id);
      model.markObservationChanged(managedIdentityKey(definition.id));
      scheduleBroadcast();
      runtimeLogger.info('Managed service definition deleted', { id: definition.id, stopped });
      return { status: 200, body: { ok: true, deleted: definition.id, stopped } };
    },
    serviceAction: (itemId, action) => runManagedAction(itemId, action),
    groupAction: async (action) => {
      const definitions = store.config.managed;
      const results = await Promise.all(
        definitions.map(async (definition) => {
          const result = await runManagedAction(managedIdentityKey(definition.id), action);
          return { ...result, id: definition.id };
        }),
      );
      return results;
    },
    buildIdentifier: BUILD_IDENTIFIER,
  });

  async function runManagedAction(itemId: string, action: 'start' | 'stop' | 'restart'): Promise<ManagementResult> {
    const definitionId = managedDefinitionId(itemId);
    const definition = definitionId === null ? undefined : store.config.managed.find((entry) => entry.id === definitionId);
    if (definition === undefined) {
      return { id: itemId, action, accepted: false, code: 'not_found', detail: `找不到标识为 ${itemId} 的托管服务`, identity: null, exitCode: null, pids: [] };
    }
    if (definition.disabled) {
      return { id: definition.id, action, accepted: false, code: 'disabled', detail: `${definition.label} 已停用；请先启用它再执行${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'}`, identity: null, exitCode: null, pids: [] };
    }
    if (action === 'stop') {
      const stop = await supervisor.stop(definition.id);
      return {
        id: definition.id,
        action,
        accepted: stop.ok,
        code: stop.ok ? null : (stop.code ?? null),
        detail: stop.detail,
        identity: null,
        exitCode: stop.exitCode,
        pids: [],
      };
    }
    const spec = launchTargetFor(definition);
    const result = action === 'start' ? await supervisor.start(spec) : await supervisor.restart(spec);
    if (!result.ok) {
      return {
        id: definition.id,
        action,
        accepted: false,
        code: result.code,
        detail: `${result.step}: ${result.detail}`,
        identity: null,
        exitCode: null,
        pids: result.pids ?? [],
      };
    }
    return {
      id: definition.id,
      action,
      accepted: true,
      code: null,
      detail: `${definition.label} 已${action === 'start' ? '启动' : '重启'}，运行身份 ${result.identityMode}、监管 ${result.supervision}（pid ${result.identity.pid}）`,
      identity: result.identity,
      exitCode: null,
      pids: [result.identity.pid],
    };
  }

  const bound = await api.listen();
  const indexUrl = `http://${settings.bindHost}:${bound.port}/?token=${encodeURIComponent(loaded.config.token)}`;
  runtimeLogger.info('Controller ready', {
    url: indexUrl,
    items: snapshot.items.length,
    totalItems: snapshot.totalItems,
    elevated: capabilityState.elevated,
    bootStatus: bootState.current.status,
  });
  if (bootState.current.anomalous) {
    process.stderr.write(
      `\nBOOT TASK ANOMALY: ${bootState.current.detail}\nRemedy: ${bootState.current.remedy}\nTask: ${BOOT_TASK_FULL_NAME}\n\n`,
    );
  } else if (bootState.current.status !== 'registered-and-elevated') {
    process.stderr.write(
      `\nStartup Controller is running at ${capabilityState.elevated ? 'high' : 'limited'} integrity and the boot task is ${bootState.current.status}.\n` +
        `Machine-scope operations are disabled until scripts/install-boot-task.ps1 registers ${BOOT_TASK_FULL_NAME}.\n\n`,
    );
  }
  process.stdout.write(`\nStartup Controller ready: ${indexUrl}\n\n`);

  const withController = store.config.managed.filter((definition) => definition.startWithController && !definition.disabled);
  if (withController.length > 0) {
    runtimeLogger.info('Converging managed services marked startWithController', { count: withController.length });
    void (async () => {
      for (const definition of withController) {
        try {
          const result = await supervisor.start(launchTargetFor(definition));
          if (!result.ok) {
            runtimeLogger.warn('A startWithController service did not start', {
              id: definition.id,
              code: result.code,
              step: result.step,
              detail: result.detail,
            });
          }
        } catch (error) {
          runtimeLogger.error('A startWithController service threw while starting', {
            id: definition.id,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
  }

  const refreshTimer = setInterval(() => {
    void refreshBoot().catch((error: unknown) => {
      runtimeLogger.warn('Scheduled boot status refresh failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, BOOT_REFRESH_INTERVAL_MS);
  refreshTimer.unref();

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    runtimeLogger.info('Controller shutting down');
    clearInterval(refreshTimer);
    sampler.stop();
    if (pendingBroadcast !== null) {
      clearTimeout(pendingBroadcast);
      pendingBroadcast = null;
    }
    await api.close();
    await supervisor.terminateAll();
    const reaped = await reaper.terminateAll();
    if (!reaped) {
      runtimeLogger.warn('Job Object termination reported a failure; children may still be running');
    }
    await reaper.stop();
    await host.stop();
    runtimeLogger.info('Controller stopped; child processes reaped and PowerShell host released');
  };

  return { api, host, sampler, reaper, boot: bootState.current, shutdown };
}

function parseControllerEntryArgument(argv: readonly string[]): string | null {
  const script = argv[1];
  if (script === undefined) {
    return null;
  }
  return resolve(script);
}

function emptyBootSnapshot(controllerPath: string): BootSnapshot {
  return {
    status: 'unknown',
    taskPath: BOOT_TASK.taskPath,
    taskName: BOOT_TASK.taskName,
    taskFullName: BOOT_TASK_FULL_NAME,
    taskPresent: false,
    registeredByThisInstall: false,
    installId: null,
    taskInstallId: null,
    runLevel: null,
    highestRunLevel: false,
    logonTrigger: false,
    interactivePrincipal: false,
    principalMatchesUser: false,
    actionMatches: false,
    taskEnabled: null,
    controllerElevated: false,
    integrityLevel: 'Unknown',
    anomalous: false,
    detail: `尚未探测开机任务状态（控制器入口：${controllerPath}）`,
    remedy: '等待首次探测完成',
    checkedAt: null,
    error: null,
  };
}

function managedIdentityKey(definitionId: string): string {
  return `managed:${definitionId}`;
}

function managedDefinitionId(itemId: string): string | null {
  return itemId.startsWith('managed:') ? itemId.slice('managed:'.length) : null;
}

function deriveWatchedPorts(): readonly number[] {
  return [];
}

function isRecoverableStreamError(error: Error): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'EPIPE' || code === 'ECONNRESET' || code === 'ERR_STREAM_DESTROYED';
}

async function main(): Promise<void> {
  const controller = await startController();
  const logger = createConsoleLogger('info');
  const shutdownOnce = async (signal: string): Promise<void> => {
    logger.info('Received shutdown signal', { signal });
    try {
      await controller.shutdown();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => {
    void shutdownOnce('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdownOnce('SIGTERM');
  });
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { message: error.message });
    if (isRecoverableStreamError(error)) {
      return;
    }
    void controller.shutdown().finally(() => {
      process.exit(1);
    });
  });
}

const isEntryPoint = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntryPoint) {
  main().catch(async (error: unknown) => {
    if (error instanceof ConfigError) {
      process.stderr.write(`\n${error.message}\n\n`);
      process.exit(2);
    }
    if (error instanceof PortInUseError) {
      process.stderr.write(`\n${error.message}\n\n`);
      process.exit(3);
    }
    process.stderr.write(`\nStartup failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
    process.exit(1);
  });
}

export type { ControllerSnapshot };



