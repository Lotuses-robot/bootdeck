import type { BootSnapshot, BootStatus } from '../model/types.ts';
import type { BootTaskProbe, BootTaskTarget, HostClient, TokenProbe } from '../host/client.ts';
import type { Logger } from '../util/log.ts';

export const BOOT_TASK_PATH = '\\StartupController\\';
export const BOOT_TASK_NAME = 'StartupController';

export const BOOT_TASK: BootTaskTarget = { taskPath: BOOT_TASK_PATH, taskName: BOOT_TASK_NAME };

export const BOOT_TASK_FULL_NAME = `${BOOT_TASK_PATH}${BOOT_TASK_NAME}`;

export interface BootInstallState {
  readonly installId: string | null;
  readonly taskXmlHash: string | null;
  readonly taskPath: string;
  readonly taskName: string;
  readonly controllerPath: string | null;
  readonly launchExecutable: string | null;
  readonly launchArguments: string | null;
}

export interface BootStatusProbeOptions {
  readonly host: HostClient;
  readonly logger: Logger;
  readonly target: BootTaskTarget;
  readonly readInstallState: () => Promise<BootInstallState>;
  readonly controllerEntryPath: string;
}

interface Classification {
  readonly status: BootStatus;
  readonly anomalous: boolean;
  readonly detail: string;
  readonly remedy: string;
}

function normalizePathValue(value: string): string {
  return value.replace(/^"|"$/g, '').trim().replace(/\//g, '\\').toLowerCase();
}

function actionLaunchesController(probe: BootTaskProbe, installState: BootInstallState, controllerEntryPath: string): boolean {
  if (probe.actionExecute === null) {
    return false;
  }
  if (installState.launchExecutable !== null) {
    const executeOk = normalizePathValue(probe.actionExecute) === normalizePathValue(installState.launchExecutable);
    const recordedArguments = (installState.launchArguments ?? '').trim().toLowerCase();
    const actualArguments = (probe.actionArguments ?? '').trim().toLowerCase();
    return executeOk && recordedArguments === actualArguments;
  }
  const actual = `${probe.actionExecute} ${probe.actionArguments ?? ''}`;
  return actual.toLowerCase().includes(controllerEntryPath.toLowerCase());
}

export function classifyBootState(
  probe: BootTaskProbe,
  installState: BootInstallState,
  token: TokenProbe,
  controllerEntryPath: string,
): Classification {
  const loggedOnSid = token.userSid;
  if (!probe.present) {
    return {
      status: 'not-registered',
      anomalous: false,
      detail:
        installState.taskXmlHash === null
          ? '本安装从未注册过开机任务'
          : '本安装曾注册过开机任务，但它现在已不存在',
      remedy: '运行一次 scripts/install-boot-task.ps1；只需一次 UAC 确认，之后不再弹窗',
    };
  }

  const runLevel = probe.runLevel ?? 'HighestAvailable';
  const highestRunLevel = runLevel === 'HighestAvailable';
  const logonTrigger = probe.triggers.some((trigger) => trigger === 'LogonTrigger');
  const logonType = (probe.logonType ?? '').replace('Token', '');
  const interactivePrincipal = logonType === 'Interactive' || logonType === 'InteractiveOrPassword';
  const principalMatchesUser = loggedOnSid !== null && probe.userIdSid === loggedOnSid;
  const actionMatches = actionLaunchesController(probe, installState, controllerEntryPath);

  const installId = installState.installId;
  const taskXmMatches = installState.taskXmlHash === null || installState.taskXmlHash === probe.xmlHash;

  if (installId === null) {
    return {
      status: 'registered-elsewhere',
      anomalous: true,
      detail: `存在名为 ${probe.taskPath} 的任务，但本安装没有它的注册记录，说明它由其他程序创建`,
      remedy:
        '先检查该任务再决定是否信任它；如果它不是你期望的控制器启动器，用 scripts/uninstall-boot-task.ps1 删除后重新运行安装脚本',
    };
  }

  if (probe.installId !== installId) {
    return {
      status: 'registered-elsewhere',
      anomalous: true,
      detail:
        probe.installId === null
          ? '该任务没有安装标记，不是本安装脚本写入的'
          : '该任务带有另一套安装标记，归属其他安装',
      remedy: '重新运行 scripts/install-boot-task.ps1，用本安装的注册替换它',
    };
  }

  if (!runLevel.includes('Highest') || !logonTrigger || !interactivePrincipal || !principalMatchesUser || !actionMatches) {
    const problems: string[] = [];
    if (!highestRunLevel) {
      problems.push(`运行级别为 ${runLevel}`);
    }
    if (!logonTrigger) {
      problems.push('没有登录时触发的触发器');
    }
    if (!interactivePrincipal) {
      problems.push(`登录类型为 ${probe.logonType ?? 'unset'}`);
    }
    if (!principalMatchesUser) {
      problems.push(`运行主体是 ${probe.userId ?? 'unknown'}，不是当前登录用户`);
    }
    if (!actionMatches) {
      problems.push(`动作运行的是 ${probe.actionExecute ?? 'nothing'}，不是控制器入口`);
    }
    return {
      status: 'registered-elsewhere',
      anomalous: true,
      detail: `该任务带有本安装的标记，但定义已被改动：${problems.join('；')}`,
      remedy: '重新运行 scripts/install-boot-task.ps1 以恢复期望的定义',
    };
  }

  if (!token.elevated) {
    return {
      status: 'registered-but-unelevated',
      anomalous: true,
      detail: `开机任务已注册，本应以 High 完整性启动控制器，但当前进程的完整性级别是 ${token.integrityLevel}${taskXmMatches ? '' : '（任务定义也与记录的注册不一致）'}`,
      remedy:
        '这个控制器不是由开机任务启动的；请关闭它并从计划任务启动控制器，或重新运行 scripts/install-boot-task.ps1',
    };
  }

  return {
    status: 'registered-and-elevated',
    anomalous: false,
    detail: `开机任务已注册且与本安装一致，控制器持有 ${token.integrityLevel} 完整性的管理员令牌`,
    remedy: 'none',
  };
}

export async function probeBootStatus(options: BootStatusProbeOptions): Promise<BootSnapshot> {
  const base = {
    taskPath: options.target.taskPath,
    taskName: options.target.taskName,
    taskFullName: `${options.target.taskPath}${options.target.taskName}`,
    checkedAt: Date.now(),
  };
  try {
    const [token, probe, installState] = await Promise.all([
      options.host.probeToken(),
      options.host.probeBootTask(options.target),
      options.readInstallState(),
    ]);
    const result = classifyBootState(probe, installState, token, options.controllerEntryPath);
    if (result.anomalous) {
      options.logger.error('Boot task state is anomalous', { status: result.status, detail: result.detail, remedy: result.remedy });
    } else if (result.status !== 'registered-and-elevated') {
      options.logger.warn('Controller is running without a registered boot task', { status: result.status, detail: result.detail });
    }
    return {
      ...base,
      status: result.status,
      taskPresent: probe.present,
      registeredByThisInstall:
        installState.installId !== null && probe.installId === installState.installId,
      installId: installState.installId,
      taskInstallId: probe.installId,
      runLevel: probe.runLevel,
      highestRunLevel: probe.present && (probe.runLevel ?? 'HighestAvailable') === 'HighestAvailable',
      logonTrigger: probe.triggers.includes('LogonTrigger'),
      interactivePrincipal: (probe.logonType ?? '').replace('Token', '') === 'Interactive',
      principalMatchesUser: token.userSid !== null && probe.userIdSid === token.userSid,
      actionMatches: probe.present && actionLaunchesController(probe, installState, options.controllerEntryPath),
      taskEnabled: probe.enabled,
      controllerElevated: token.elevated,
      integrityLevel: token.integrityLevel,
      anomalous: result.anomalous,
      detail: result.detail,
      remedy: result.remedy,
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.logger.warn('Boot status probe failed', { message });
    return {
      ...base,
      status: 'unknown',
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
      detail: '无法判定开机任务状态：主机 control 查询失败',
      remedy: '确认 PowerShell 主机正常后重试',
      error: message,
    };
  }
}
