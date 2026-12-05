import type { HostClient, HostResponse } from '../host/client.ts';
import type { Logger } from '../util/log.ts';
import type { ItemSource } from '../model/types.ts';

export interface AutostartOperation {
  readonly scope: 'current-user' | 'machine';
  readonly keyKind: 'Run' | 'Run32' | 'StartupFolder' | 'StartupFolder32' | 'ScheduledTask';
  readonly entryName: string;
  readonly taskPath: string | null;
  readonly enabled: boolean;
}

export interface AdoptionOutcome {
  readonly accepted: true;
  readonly detail: string;
  readonly observedEnabled: boolean | null;
}

export type AdoptionErrorCode =
  | 'not_found'
  | 'not_supported'
  | 'insufficient_privilege'
  | 'write_failed'
  | 'host_unavailable'
  | 'verification_failed';

export interface AdoptionFailure {
  readonly accepted: false;
  readonly code: AdoptionErrorCode;
  readonly detail: string;
}

const SUPPORTED_SOURCES: ReadonlySet<ItemSource> = new Set<ItemSource>(['run-key', 'startup-folder', 'logon-task']);

export function supportsAdoption(source: ItemSource): boolean {
  return SUPPORTED_SOURCES.has(source);
}

interface HostAdoptData {
  readonly state?: { readonly state?: string };
}

export class ExecutionLayer {
  private readonly host: HostClient;
  private readonly logger: Logger;

  constructor(host: HostClient, logger: Logger) {
    this.host = host;
    this.logger = logger;
  }

  async setAutostartEnabled(operation: AutostartOperation): Promise<AdoptionOutcome | AdoptionFailure> {
    let response: HostResponse<HostAdoptData>;
    try {
      response = await this.host.request<HostAdoptData>({
        tier: 'adopt',
        queries: ['setAutostartState'],
        params: {
          scope: operation.scope,
          keyKind: operation.keyKind,
          entryName: operation.entryName,
          taskPath: operation.taskPath,
          enabled: operation.enabled,
        },
      });
    } catch (error) {
      return {
        accepted: false,
        code: 'host_unavailable',
        detail: error instanceof Error ? error.message : String(error),
      };
    }

    if (!response.ok) {
      const first = response.errors?.[0];
      const code = first?.code === 'insufficient_privilege' ? 'insufficient_privilege' : 'write_failed';
      return { accepted: false, code, detail: first?.message ?? '接管请求失败' };
    }

    const state = response.data.state?.state ?? null;
    const expected = operation.enabled ? 'enabled' : 'disabled';
    if (state !== expected) {
      return {
        accepted: false,
        code: 'verification_failed',
        detail: `请求写入 "${expected}" 后，来源回报的状态是 "${state ?? 'unknown'}"`,
      };
    }
    const target =
      operation.keyKind === 'ScheduledTask'
        ? `${operation.taskPath ?? ''}${operation.entryName}`
        : `${operation.scope} StartupApproved\\${operation.keyKind}\\${operation.entryName}`;
    this.logger.info('Autostart state changed', {
      scope: operation.scope,
      keyKind: operation.keyKind,
      entryName: operation.entryName,
      enabled: operation.enabled,
    });
    return {
      accepted: true,
      detail: `${target} 已${operation.enabled ? '启用' : '停用'}`,
      observedEnabled: state === 'enabled',
    };
  }
}
