export interface SamplePoint {
  readonly t: number;
  readonly cpuPercent: number | null;
  readonly memoryBytes: number | null;
  readonly gap: boolean;
}

export interface RingBufferOptions {
  readonly capacity: number;
  readonly downsampleFactor: number;
}

interface RawSample {
  readonly t: number;
  readonly cpuSum: number | null;
  readonly cpuCount: number;
  readonly memorySum: number | null;
  readonly memoryCount: number;
  readonly minMemory: number | null;
  readonly maxMemory: number | null;
  readonly minCpu: number | null;
  readonly maxCpu: number | null;
  readonly gap: boolean;
}

function emptyRaw(t: number, gap: boolean): RawSample {
  return {
    t,
    cpuSum: null,
    cpuCount: 0,
    memorySum: null,
    memoryCount: 0,
    minMemory: null,
    maxMemory: null,
    minCpu: null,
    maxCpu: null,
    gap,
  };
}

function foldInto(target: RawSample, source: RawSample): RawSample {
  const memorySum = source.memorySum === null ? target.memorySum : (target.memorySum ?? 0) + source.memorySum;
  const memoryCount = target.memoryCount + source.memoryCount;
  const cpuSum = source.cpuSum === null ? target.cpuSum : (target.cpuSum ?? 0) + source.cpuSum;
  const cpuCount = target.cpuCount + source.cpuCount;
  return {
    t: source.t,
    cpuSum,
    cpuCount,
    memorySum,
    memoryCount,
    minMemory: minimum(target.minMemory, source.minMemory),
    maxMemory: maximum(target.maxMemory, source.maxMemory),
    minCpu: minimum(target.minCpu, source.minCpu),
    maxCpu: maximum(target.maxCpu, source.maxCpu),
    gap: target.gap && source.gap,
  };
}

function minimum(left: number | null, right: number | null): number | null {
  if (left === null) {
    return right;
  }
  if (right === null) {
    return left;
  }
  return Math.min(left, right);
}

function maximum(left: number | null, right: number | null): number | null {
  if (left === null) {
    return right;
  }
  if (right === null) {
    return left;
  }
  return Math.max(left, right);
}

function toPoint(sample: RawSample): SamplePoint {
  return {
    t: sample.t,
    cpuPercent: sample.cpuCount === 0 || sample.cpuSum === null ? null : sample.cpuSum / sample.cpuCount,
    memoryBytes: sample.memoryCount === 0 || sample.memorySum === null ? null : sample.memorySum / sample.memoryCount,
    gap: sample.gap,
  };
}

export class SampleRing {
  private readonly capacity: number;
  private readonly factor: number;
  private samples: RawSample[] = [];
  private lastTimestamp: number | null = null;

  constructor(options: RingBufferOptions) {
    this.capacity = Math.max(2, options.capacity);
    this.factor = Math.max(2, options.downsampleFactor);
  }

  get size(): number {
    return this.samples.length;
  }

  push(cpuPercent: number | null, memoryBytes: number | null, timestamp: number): void {
    this.append({
      t: timestamp,
      cpuSum: cpuPercent,
      cpuCount: cpuPercent === null ? 0 : 1,
      memorySum: memoryBytes,
      memoryCount: memoryBytes === null ? 0 : 1,
      minMemory: memoryBytes,
      maxMemory: memoryBytes,
      minCpu: cpuPercent,
      maxCpu: cpuPercent,
      gap: false,
    });
  }

  pushGap(timestamp: number): void {
    if (this.lastTimestamp !== null && this.lastTimestamp === timestamp) {
      return;
    }
    this.append(emptyRaw(timestamp, true));
  }

  private append(raw: RawSample): void {
    this.lastTimestamp = raw.t;
    this.samples.push(raw);
    if (this.samples.length > this.capacity) {
      this.samples = this.coalesce(this.samples);
    }
  }

  private coalesce(samples: readonly RawSample[]): RawSample[] {
    const merged: RawSample[] = [];
    for (let index = 0; index < samples.length; index += this.factor) {
      const first = samples[index];
      if (first === undefined) {
        continue;
      }
      let folded = first;
      for (let offset = 1; offset < this.factor; offset += 1) {
        const next = samples[index + offset];
        if (next === undefined) {
          break;
        }
        folded = foldInto(folded, next);
      }
      merged.push(folded);
    }
    return merged;
  }

  series(): readonly SamplePoint[] {
    return this.samples.map(toPoint);
  }

  clear(): void {
    this.samples = [];
    this.lastTimestamp = null;
  }
}

export class SampleRingRegistry {
  private readonly rings = new Map<string, SampleRing>();
  private readonly capacity: number;
  private readonly factor: number;

  constructor(options: RingBufferOptions) {
    this.capacity = options.capacity;
    this.factor = options.downsampleFactor;
  }

  ring(key: string): SampleRing {
    let existing = this.rings.get(key);
    if (existing === undefined) {
      existing = new SampleRing({ capacity: this.capacity, downsampleFactor: this.factor });
      this.rings.set(key, existing);
    }
    return existing;
  }

  drop(key: string): void {
    this.rings.delete(key);
  }

  retainOnly(keys: ReadonlySet<string>): void {
    for (const key of [...this.rings.keys()]) {
      if (!keys.has(key)) {
        this.rings.delete(key);
      }
    }
  }

  seriesFor(key: string): readonly SamplePoint[] {
    return this.rings.get(key)?.series() ?? [];
  }

  keys(): readonly string[] {
    return [...this.rings.keys()];
  }
}
