import type { HostClient } from '../host/client.ts';
import type { Logger } from '../util/log.ts';
import type { JsonObject } from '../util/json.ts';
import type {
  FastAdapter,
  FastSample,
  MediumAdapter,
  MediumSample,
  SamplingContext,
  SlowAdapter,
  SlowSample,
} from './types.ts';

export interface SamplingIntervals {
  readonly fastIdleMs: number;
  readonly fastActiveMs: number;
  readonly mediumMs: number;
  readonly slowMs: number;
}

export type SamplerEvent =
  | { readonly kind: 'fast'; readonly sample: FastSample }
  | { readonly kind: 'medium'; readonly sample: MediumSample }
  | { readonly kind: 'slow'; readonly sample: SlowSample }
  | { readonly kind: 'gap'; readonly tier: 'fast' | 'medium' | 'slow'; readonly at: number; readonly reason: string };

export type SamplerListener = (event: SamplerEvent) => void;

export interface SamplerOptions {
  readonly host: HostClient;
  readonly logger: Logger;
  readonly fastAdapters: readonly FastAdapter[];
  readonly mediumAdapters: readonly MediumAdapter[];
  readonly slowAdapters: readonly SlowAdapter[];
  readonly intervals: SamplingIntervals;
  readonly watchedPorts: () => readonly number[];
}

export interface SamplerStats {
  readonly fastCycles: number;
  readonly mediumCycles: number;
  readonly slowCycles: number;
  readonly fastFailures: number;
  readonly mediumFailures: number;
  readonly slowFailures: number;
  readonly lastFastAt: number | null;
  readonly lastMediumAt: number | null;
  readonly lastSlowAt: number | null;
  readonly lastGapAt: number | null;
  readonly lastFailure: string | null;
}

interface TierLoop {
  readonly tier: 'fast' | 'medium' | 'slow';
  expectedIntervalMs: number;
  timer: NodeJS.Timeout | null;
  running: boolean;
  lastStartedAt: number | null;
  lastCompletedAt: number | null;
}

const LATENESS_FACTOR = 1.75;

function mergeParams(queries: readonly { readonly params: Record<string, unknown> }[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const query of queries) {
    for (const [key, value] of Object.entries(query.params)) {
      merged[key] = value;
    }
  }
  return merged;
}

export class Sampler {
  private readonly options: SamplerOptions;
  private readonly listeners = new Set<SamplerListener>();
  private readonly loops: Record<'fast' | 'medium' | 'slow', TierLoop>;
  private stats: SamplerStats = {
    fastCycles: 0,
    mediumCycles: 0,
    slowCycles: 0,
    fastFailures: 0,
    mediumFailures: 0,
    slowFailures: 0,
    lastFastAt: null,
    lastMediumAt: null,
    lastSlowAt: null,
    lastGapAt: null,
    lastFailure: null,
  };
  private subscriberWeight: number;
  private stopped = true;
  private readonly hostReplays = new Set<number>();
  private readonly inFlight = new Map<'fast' | 'medium' | 'slow', Promise<void>>();

  constructor(options: SamplerOptions) {
    this.options = options;
    this.subscriberWeight = options.intervals.fastIdleMs;
    this.loops = {
      fast: { tier: 'fast', expectedIntervalMs: options.intervals.fastIdleMs, timer: null, running: false, lastStartedAt: null, lastCompletedAt: null },
      medium: { tier: 'medium', expectedIntervalMs: options.intervals.mediumMs, timer: null, running: false, lastStartedAt: null, lastCompletedAt: null },
      slow: { tier: 'slow', expectedIntervalMs: options.intervals.slowMs, timer: null, running: false, lastStartedAt: null, lastCompletedAt: null },
    };
  }

  on(listener: SamplerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStats(): SamplerStats {
    return { ...this.stats };
  }

  setSubscriberCount(count: number): void {
    const next = count > 0 ? this.options.intervals.fastActiveMs : this.options.intervals.fastIdleMs;
    if (next === this.subscriberWeight) {
      return;
    }
    this.subscriberWeight = next;
    const fast = this.loops.fast;
    if (fast.expectedIntervalMs !== next) {
      fast.expectedIntervalMs = next;
      if (!this.stopped && !fast.running) {
        this.scheduleTier(fast, 0);
      }
    }
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.loops.fast.expectedIntervalMs = this.subscriberWeight;
    await Promise.all([this.runTier(this.loops.fast), this.runTier(this.loops.medium), this.runTier(this.loops.slow)]);
    this.scheduleTier(this.loops.fast, this.loops.fast.expectedIntervalMs);
    this.scheduleTier(this.loops.medium, this.loops.medium.expectedIntervalMs);
    this.scheduleTier(this.loops.slow, this.loops.slow.expectedIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    for (const loop of Object.values(this.loops)) {
      if (loop.timer !== null) {
        clearTimeout(loop.timer);
        loop.timer = null;
      }
    }
  }

  get running(): boolean {
    return !this.stopped;
  }

  async resampleMedium(): Promise<void> {
    if (this.stopped) {
      return;
    }
    const loop = this.loops.medium;
    if (loop.timer !== null) {
      clearTimeout(loop.timer);
      loop.timer = null;
    }
    const inFlight = this.inFlight.get('medium');
    if (inFlight !== undefined) {
      await inFlight;
    }
    if (this.stopped) {
      return;
    }
    await this.runTier(loop);
    this.scheduleTier(loop, loop.expectedIntervalMs);
  }

  async resampleSlow(): Promise<void> {
    if (this.stopped) {
      return;
    }
    const loop = this.loops.slow;
    if (loop.timer !== null) {
      clearTimeout(loop.timer);
      loop.timer = null;
    }
    const inFlight = this.inFlight.get('slow');
    if (inFlight !== undefined) {
      await inFlight;
    }
    if (this.stopped) {
      return;
    }
    await this.runTier(loop);
    this.scheduleTier(loop, loop.expectedIntervalMs);
  }

  private scheduleTier(loop: TierLoop, delayMs: number): void {
    if (this.stopped) {
      return;
    }
    if (loop.timer !== null) {
      clearTimeout(loop.timer);
    }
    loop.timer = setTimeout(() => {
      loop.timer = null;
      void this.runTier(loop).then(() => {
        if (!this.stopped) {
          this.scheduleTier(loop, loop.expectedIntervalMs);
        }
      });
    }, Math.max(0, delayMs));
    loop.timer.unref();
  }

  private runTier(loop: TierLoop): Promise<void> {
    if (this.stopped) {
      return Promise.resolve();
    }
    const existing = this.inFlight.get(loop.tier);
    if (existing !== undefined) {
      return existing;
    }
    const execution = this.executeTier(loop).finally(() => {
      this.inFlight.delete(loop.tier);
    });
    this.inFlight.set(loop.tier, execution);
    return execution;
  }

  private async executeTier(loop: TierLoop): Promise<void> {
    if (this.stopped || loop.running) {
      return;
    }
    loop.running = true;
    loop.lastStartedAt = Date.now();
    const startedAt = loop.lastStartedAt;
    try {
      if (loop.lastCompletedAt !== null && startedAt - loop.lastCompletedAt > loop.expectedIntervalMs * LATENESS_FACTOR) {
        this.stats = { ...this.stats, lastGapAt: startedAt };
        this.options.logger.warn('Sampling cycle started late; recording explicit gap', {
          tier: loop.tier,
          elapsedMs: startedAt - loop.lastCompletedAt,
          expectedMs: loop.expectedIntervalMs,
        });
        this.emit({ kind: 'gap', tier: loop.tier, at: startedAt, reason: 'previous cycle exceeded its period' });
      }
      if (loop.tier === 'fast') {
        await this.runFast();
      } else if (loop.tier === 'medium') {
        await this.runMedium();
      } else {
        await this.runSlow();
      }
      loop.lastCompletedAt = Date.now();
      this.detectHostRestart();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.stats = {
        ...this.stats,
        lastFailure: message,
        fastFailures: loop.tier === 'fast' ? this.stats.fastFailures + 1 : this.stats.fastFailures,
        mediumFailures: loop.tier === 'medium' ? this.stats.mediumFailures + 1 : this.stats.mediumFailures,
        slowFailures: loop.tier === 'slow' ? this.stats.slowFailures + 1 : this.stats.slowFailures,
      };
      const now = Date.now();
      this.stats = { ...this.stats, lastGapAt: now };
      this.options.logger.warn('Sampling cycle failed; recording explicit gap', { tier: loop.tier, message });
      this.emit({ kind: 'gap', tier: loop.tier, at: now, reason: message });
    } finally {
      loop.running = false;
    }
  }

  private async runFast(): Promise<void> {
    const context: SamplingContext = { watchedPorts: this.options.watchedPorts() };
    const queries = this.options.fastAdapters.map((adapter) => adapter.query(context));
    const response = await this.options.host.request<JsonObject>({
      tier: 'fast',
      queries: queries.map((entry) => entry.name),
      params: mergeParams(queries),
    });
    if (response.ok !== true) {
      const detail = (response.errors ?? []).map((entry) => `${entry.code}: ${entry.message}`).join('; ');
      throw new Error(detail.length > 0 ? detail : '快档采样回报失败');
    }
    const at = Date.now();
    let merged: Partial<FastSample> = {};
    for (const adapter of this.options.fastAdapters) {
      merged = { ...merged, ...adapter.parse(response.data) };
    }
    const complete: FastSample = {
      at,
      processes: merged.processes ?? [],
      listeners: merged.listeners ?? [],
      checkedPorts: merged.checkedPorts ?? [...context.watchedPorts],
    };
    this.stats = {
      ...this.stats,
      fastCycles: this.stats.fastCycles + 1,
      lastFastAt: at,
      lastFailure: null,
    };
    this.emit({ kind: 'fast', sample: complete });
  }

  private async runMedium(): Promise<void> {
    const queries = this.options.mediumAdapters.map((adapter) => adapter.query({ watchedPorts: [] }));
    const response = await this.options.host.request<JsonObject>({
      tier: 'medium',
      queries: queries.map((entry) => entry.name),
      params: mergeParams(queries),
    });
    if (response.ok !== true) {
      const detail = (response.errors ?? []).map((entry) => `${entry.code}: ${entry.message}`).join('; ');
      throw new Error(detail.length > 0 ? detail : '中档采样回报失败');
    }
    const at = Date.now();
    let merged: Partial<MediumSample> = {};
    for (const adapter of this.options.mediumAdapters) {
      merged = { ...merged, ...adapter.parse(response.data) };
    }
    const sample: MediumSample = {
      at,
      services: merged.services ?? [],
      ports: merged.ports ?? [],
      processTree: merged.processTree ?? [],
      autostart: merged.autostart ?? {
        runKeys: [],
        approved: [],
        startupFolders: { currentUser: '', common: '', entries: [] },
      },
    };
    this.stats = { ...this.stats, mediumCycles: this.stats.mediumCycles + 1, lastMediumAt: at };
    this.emit({ kind: 'medium', sample });
  }

  private async runSlow(): Promise<void> {
    const queries = this.options.slowAdapters.map((adapter) => adapter.query({ watchedPorts: [] }));
    const response = await this.options.host.request<JsonObject>({
      tier: 'slow',
      queries: queries.map((entry) => entry.name),
      params: mergeParams(queries),
    });
    if (response.ok !== true) {
      const detail = (response.errors ?? []).map((entry) => `${entry.code}: ${entry.message}`).join('; ');
      throw new Error(detail.length > 0 ? detail : '慢档采样回报失败');
    }
    const at = Date.now();
    let merged: Partial<SlowSample> = {};
    for (const adapter of this.options.slowAdapters) {
      merged = { ...merged, ...adapter.parse(response.data) };
    }
    const sample: SlowSample = { at, tasks: merged.tasks ?? [] };
    this.stats = { ...this.stats, slowCycles: this.stats.slowCycles + 1, lastSlowAt: at };
    this.emit({ kind: 'slow', sample });
  }

  private detectHostRestart(): void {
    if (this.stopped) {
      return;
    }
    const health = this.options.host.health();
    if (health.status !== 'ready' || health.pid === null) {
      return;
    }
    if (this.hostReplays.has(health.pid)) {
      return;
    }
    this.hostReplays.add(health.pid);
    if (this.hostReplays.size > 8) {
      const oldest = this.hostReplays.values().next().value;
      if (oldest !== undefined) {
        this.hostReplays.delete(oldest);
      }
    }
    void this.options.host.replayColdStart().catch((error: unknown) => {
      this.options.logger.warn('Replay after host restart failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private emit(event: SamplerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.options.logger.error('Sampler listener threw', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}
