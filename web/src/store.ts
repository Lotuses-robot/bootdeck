import type {
  AnomalyCheck,
  AnomalyEntry,
  HealthSnapshot,
  HostSeriesSnapshot,
  IncrementalFrame,
  ManagedItemSnapshot,
  PortObservation,
  Receipt,
  SamplePoint,
  SnapshotResponse,
  SnapshotView,
} from './types';

const MAX_SERIES_POINTS = 720;
const MAX_HOST_POINTS = 720;

export type SeriesState = 'live' | 'nodata';
export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'unauthorized';

export interface ItemView {
  readonly snapshot: ManagedItemSnapshot;
  readonly latest: SamplePoint | null;
  readonly seriesState: SeriesState;
  readonly itemKey: string;
}

export interface MetricView {
  readonly latest: SamplePoint | null;
  readonly seriesState: SeriesState;
  readonly itemKey: string;
}

export interface Summary {
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly runningCount: number;
  readonly gapCount: number;
  readonly itemCount: number;
  readonly generatedAt: number | null;
}

export interface ConnectionView {
  readonly state: ConnectionState;
  readonly detail: string | null;
  readonly frames: number;
}

export interface ReceiptEntry {
  readonly key: string;
  readonly receipt: Receipt | null;
  readonly itemId: string;
  readonly label: string;
  readonly action: string;
  readonly accepted: boolean;
  readonly detail: string;
  readonly at: number;
}

type Listener = () => void;
type SeriesListener = (appended: readonly SamplePoint[], reset: boolean) => void;
type MetricListener = (view: MetricView) => void;

interface SeriesBuffer {
  readonly points: SamplePoint[];
  numeric: number;
  lastT: number;
}

const EMPTY_SUMMARY: Summary = {
  cpuPercent: 0,
  memoryBytes: 0,
  runningCount: 0,
  gapCount: 0,
  itemCount: 0,
  generatedAt: null,
};

function summaryOf(items: Iterable<ItemView>): Summary {
  let cpuPercent = 0;
  let memoryBytes = 0;
  let runningCount = 0;
  let gapCount = 0;
  let itemCount = 0;
  let generatedAt: number | null = null;
  for (const item of items) {
    if (item.snapshot.provenance === 'microsoft') {
      continue;
    }
    itemCount += 1;
    const point = item.latest;
    if (point === null || point.gap) {
      gapCount += 1;
      continue;
    }
    if (point.cpuPercent !== null) {
      cpuPercent += point.cpuPercent;
    }
    if (point.memoryBytes !== null) {
      memoryBytes += point.memoryBytes;
    }
    if (item.snapshot.observation.observed === 'running') {
      runningCount += 1;
    }
    if (generatedAt === null || point.t > generatedAt) {
      generatedAt = point.t;
    }
  }
  return { cpuPercent, memoryBytes, runningCount, gapCount, itemCount, generatedAt };
}

function healthEquals(left: HealthSnapshot | null, right: HealthSnapshot): boolean {
  if (left === null) {
    return false;
  }
  return (
    left.status === right.status &&
    left.hostStatus === right.hostStatus &&
    left.hostPid === right.hostPid &&
    left.hostRestarts === right.hostRestarts &&
    left.samplingCycles === right.samplingCycles &&
    left.lastFastSampleAt === right.lastFastSampleAt &&
    left.lastMediumSampleAt === right.lastMediumSampleAt &&
    left.lastSlowSampleAt === right.lastSlowSampleAt &&
    left.lastError === right.lastError &&
    left.gaps.fast === right.gaps.fast &&
    left.gaps.medium === right.gaps.medium &&
    left.gaps.slow === right.gaps.slow &&
    left.capabilities.elevated === right.capabilities.elevated &&
    left.capabilities.user === right.capabilities.user &&
    left.boot.status === right.boot.status &&
    left.boot.anomalous === right.boot.anomalous &&
    left.boot.detail === right.boot.detail &&
    left.reaping.assignedProcesses === right.reaping.assignedProcesses &&
    left.reaping.lastError === right.reaping.lastError
  );
}

export class ConsoleStore {
  private items = new Map<string, ItemView>();
  private seriesBuffers = new Map<string, SeriesBuffer>();
  private metrics = new Map<string, MetricView>();
  private ids: string[] = [];
  private health: HealthSnapshot | null = null;
  private ports: readonly PortObservation[] = [];
  private anomalies: readonly AnomalyEntry[] = [];
  private checks: readonly AnomalyCheck[] = [];
  private anomaliesAt: number | null = null;
  private summary: Summary = EMPTY_SUMMARY;
  private host: HostSeriesSnapshot = { cpuPercent: null, memoryBytes: null, series: [] };
  private hostLastT = Number.NEGATIVE_INFINITY;
  private connection: ConnectionView = { state: 'connecting', detail: null, frames: 0 };
  private receipts: readonly ReceiptEntry[] = [];
  private localRevision = 0;

  private readonly itemListeners = new Map<string, Set<Listener>>();
  private readonly metricListeners = new Map<string, Set<MetricListener>>();
  private readonly seriesListeners = new Map<string, Set<SeriesListener>>();
  private readonly idsListeners = new Set<Listener>();
  private readonly healthListeners = new Set<Listener>();
  private readonly portListeners = new Set<Listener>();
  private readonly summaryListeners = new Set<Listener>();
  private readonly hostListeners = new Set<Listener>();
  private readonly connectionListeners = new Set<Listener>();
  private readonly receiptListeners = new Set<Listener>();
  private readonly resetListeners = new Set<Listener>();
  private readonly revisionListeners = new Set<Listener>();
  private readonly anomalyListeners = new Set<Listener>();
  private readonly viewRequestListeners = new Set<(view: SnapshotView) => void>();

  getRevision = (): number => this.localRevision;

  subscribeRevision = (listener: Listener): (() => void) => {
    this.revisionListeners.add(listener);
    return () => {
      this.revisionListeners.delete(listener);
    };
  };

  requestView(view: SnapshotView): void {
    for (const listener of this.viewRequestListeners) {
      listener(view);
    }
  }

  onViewRequest(listener: (view: SnapshotView) => void): () => void {
    this.viewRequestListeners.add(listener);
    return () => {
      this.viewRequestListeners.delete(listener);
    };
  }

  private setRevision(revision: number): void {
    if (revision === this.localRevision) {
      return;
    }
    this.localRevision = revision;
    this.notify(this.revisionListeners);
  }

  subscribeReset = (listener: Listener): (() => void) => {
    this.resetListeners.add(listener);
    return () => {
      this.resetListeners.delete(listener);
    };
  };

  subscribeIds = (listener: Listener): (() => void) => {
    this.idsListeners.add(listener);
    return () => {
      this.idsListeners.delete(listener);
    };
  };

  getIds = (): readonly string[] => this.ids;

  subscribeItem(id: string, listener: Listener): () => void {
    let bucket = this.itemListeners.get(id);
    if (bucket === undefined) {
      bucket = new Set();
      this.itemListeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) {
        this.itemListeners.delete(id);
      }
    };
  }

  getItem = (id: string): ItemView | undefined => this.items.get(id);

  subscribeSeries(id: string, listener: SeriesListener): () => void {
    let bucket = this.seriesListeners.get(id);
    if (bucket === undefined) {
      bucket = new Set();
      this.seriesListeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) {
        this.seriesListeners.delete(id);
      }
    };
  }

  getSeries = (id: string): readonly SamplePoint[] => this.seriesBuffers.get(id)?.points ?? [];

  subscribeHealth = (listener: Listener): (() => void) => {
    this.healthListeners.add(listener);
    return () => {
      this.healthListeners.delete(listener);
    };
  };

  getHealth = (): HealthSnapshot | null => this.health;

  subscribePorts = (listener: Listener): (() => void) => {
    this.portListeners.add(listener);
    return () => {
      this.portListeners.delete(listener);
    };
  };

  getPorts = (): readonly PortObservation[] => this.ports;

  subscribeSummary = (listener: Listener): (() => void) => {
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
    };
  };

  getSummary = (): Summary => this.summary;

  subscribeHost = (listener: Listener): (() => void) => {
    this.hostListeners.add(listener);
    return () => {
      this.hostListeners.delete(listener);
    };
  };

  getHost = (): HostSeriesSnapshot => this.host;

  subscribeAnomalies = (listener: Listener): (() => void) => {
    this.anomalyListeners.add(listener);
    return () => {
      this.anomalyListeners.delete(listener);
    };
  };

  getAnomalies = (): readonly AnomalyEntry[] => this.anomalies;

  getChecks = (): readonly AnomalyCheck[] => this.checks;

  getAnomaliesAt = (): number | null => this.anomaliesAt;

  replaceAnomalies(entries: readonly AnomalyEntry[], checks: readonly AnomalyCheck[], at: number): void {
    this.anomalies = entries;
    this.checks = checks;
    this.anomaliesAt = at;
    this.notify(this.anomalyListeners);
  }

  subscribeConnection = (listener: Listener): (() => void) => {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  };

  getConnection = (): ConnectionView => this.connection;

  subscribeReceipts = (listener: Listener): (() => void) => {
    this.receiptListeners.add(listener);
    return () => {
      this.receiptListeners.delete(listener);
    };
  };

  getReceipts = (): readonly ReceiptEntry[] => this.receipts;

  private notify(listeners: Iterable<Listener>): void {
    for (const listener of listeners) {
      listener();
    }
  }

  private notifyIds(): void {
    this.notify(this.idsListeners);
  }

  private replaceHealth(next: HealthSnapshot): void {
    if (healthEquals(this.health, next)) {
      return;
    }
    this.health = next;
    this.notify(this.healthListeners);
  }

  private rebuildSummary(): void {
    const next = summaryOf(this.items.values());
    const same =
      next.cpuPercent === this.summary.cpuPercent &&
      next.memoryBytes === this.summary.memoryBytes &&
      next.runningCount === this.summary.runningCount &&
      next.gapCount === this.summary.gapCount &&
      next.itemCount === this.summary.itemCount &&
      next.generatedAt === this.summary.generatedAt;
    if (same) {
      return;
    }
    this.summary = next;
    this.notify(this.summaryListeners);
  }

  setConnection(state: ConnectionState, detail: string | null): void {
    if (this.connection.state === state && this.connection.detail === detail) {
      return;
    }
    this.connection = { state, detail, frames: this.connection.frames };
    this.notify(this.connectionListeners);
  }

  private bumpFrame(): void {
    this.connection = { ...this.connection, frames: this.connection.frames + 1 };
    this.notify(this.connectionListeners);
  }

  addReceipt(entry: ReceiptEntry): void {
    const duplicate = this.receipts.some((existing) => existing.key === entry.key);
    if (duplicate) {
      return;
    }
    this.receipts = [...this.receipts, entry];
    this.notify(this.receiptListeners);
  }

  dismissReceipt(key: string): void {
    this.receipts = this.receipts.filter((entry) => entry.key !== key);
    this.notify(this.receiptListeners);
  }

  private bufferFor(id: string): SeriesBuffer {
    let buffer = this.seriesBuffers.get(id);
    if (buffer === undefined) {
      buffer = { points: [], numeric: 0, lastT: Number.NEGATIVE_INFINITY };
      this.seriesBuffers.set(id, buffer);
    }
    return buffer;
  }

  private static isNumeric(point: SamplePoint): boolean {
    return !point.gap && (point.cpuPercent !== null || point.memoryBytes !== null);
  }

  subscribeMetric(id: string, listener: MetricListener): () => void {
    let bucket = this.metricListeners.get(id);
    if (bucket === undefined) {
      bucket = new Set();
      this.metricListeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) {
        this.metricListeners.delete(id);
      }
    };
  }

  getMetric(id: string): MetricView | undefined {
    return this.metrics.get(id);
  }

  private commitView(id: string, snapshot: ManagedItemSnapshot, buffer: SeriesBuffer): { item: ItemView; metric: MetricView } {
    const previous = this.items.get(id);
    const previousMetric = this.metrics.get(id);
    const latest = buffer.points.length > 0 ? (buffer.points[buffer.points.length - 1] ?? null) : null;
    const seriesState: SeriesState = buffer.numeric > 0 && latest !== null && !latest.gap ? 'live' : 'nodata';
    const metricKey = `${seriesState}|${latest?.t ?? 0}|${latest?.cpuPercent ?? 'n'}|${latest?.memoryBytes ?? 'n'}|${latest?.gap ?? false}`;
    const metric: MetricView =
      previousMetric !== undefined && previousMetric.itemKey === metricKey
        ? previousMetric
        : { latest, seriesState, itemKey: metricKey };
    const itemKey = `${snapshot.revision}|${metricKey}`;
    const item: ItemView =
      previous !== undefined && previous.itemKey === itemKey ? previous : { snapshot, latest, seriesState, itemKey };
    this.items.set(id, item);
    this.metrics.set(id, metric);
    return { item, metric };
  }

  private publishMetric(id: string, previous: MetricView | undefined, next: MetricView): void {
    if (previous !== undefined && previous.itemKey === next.itemKey) {
      return;
    }
    const bucket = this.metricListeners.get(id);
    if (bucket !== undefined) {
      for (const listener of bucket) {
        listener(next);
      }
    }
  }

  private trimBuffer(buffer: SeriesBuffer): boolean {
    if (buffer.points.length <= MAX_SERIES_POINTS) {
      return false;
    }
    const excess = buffer.points.length - MAX_SERIES_POINTS;
    const dropped = buffer.points.splice(0, excess);
    for (const point of dropped) {
      if (ConsoleStore.isNumeric(point)) {
        buffer.numeric -= 1;
      }
    }
    return true;
  }

  private resortIds(): void {
    this.ids = [...this.ids].sort((left, right) =>
      (this.items.get(left)?.snapshot.definition.label ?? '').localeCompare(
        this.items.get(right)?.snapshot.definition.label ?? '',
        'zh-Hans-CN',
      ),
    );
  }

  reset(snapshot: SnapshotResponse): void {
    this.setRevision(snapshot.revision);
    const previousMetrics = new Map(this.metrics);
    this.items = new Map();
    this.seriesBuffers = new Map();
    this.metrics = new Map();
    const ids: string[] = [];
    for (const item of snapshot.items) {
      const buffer = this.bufferFor(item.id);
      for (const point of item.series) {
        buffer.points.push(point);
        if (ConsoleStore.isNumeric(point)) {
          buffer.numeric += 1;
        }
        buffer.lastT = point.t;
      }
      this.trimBuffer(buffer);
      const committed = this.commitView(item.id, item, buffer);
      this.publishMetric(item.id, previousMetrics.get(item.id), committed.metric);
      ids.push(item.id);
    }
    const departed = [...this.itemListeners.keys()].filter((id) => !this.items.has(id));
    for (const id of departed) {
      const bucket = this.itemListeners.get(id);
      if (bucket !== undefined) {
        this.notify(bucket);
      }
    }
    ids.sort((left, right) =>
      (this.items.get(left)?.snapshot.definition.label ?? '').localeCompare(
        this.items.get(right)?.snapshot.definition.label ?? '',
        'zh-Hans-CN',
      ),
    );
    const membershipChanged = ids.length !== this.ids.length || ids.some((id, index) => this.ids[index] !== id);    this.ids = ids;
    this.health = snapshot.health;
    this.ports = snapshot.ports;
    this.summary = summaryOf(this.items.values());
    const hostPoints = [...snapshot.host.series];
    this.hostLastT = hostPoints.length > 0 ? (hostPoints[hostPoints.length - 1]?.t ?? Number.NEGATIVE_INFINITY) : Number.NEGATIVE_INFINITY;
    if (hostPoints.length > MAX_HOST_POINTS) {
      hostPoints.splice(0, hostPoints.length - MAX_HOST_POINTS);
    }
    this.host = { cpuPercent: snapshot.host.cpuPercent, memoryBytes: snapshot.host.memoryBytes, series: hostPoints };
    this.anomalies = snapshot.anomalies;
    this.checks = snapshot.checks;
    this.anomaliesAt = snapshot.generatedAt;
    if (membershipChanged) {
      this.notifyIds();
    }
    this.notify(this.healthListeners);
    this.notify(this.portListeners);
    this.notify(this.summaryListeners);
    this.notify(this.hostListeners);
    this.notify(this.anomalyListeners);
    this.notify(this.resetListeners);
    for (const bucket of this.itemListeners.values()) {
      this.notify(bucket);
    }
  }

  applyFrame(frame: IncrementalFrame): void {
    this.setRevision(frame.revision);

    const touched = new Set<string>();
    const appended: { id: string; points: readonly SamplePoint[]; reset: boolean }[] = [];

    for (const snapshot of frame.changed) {
      const buffer = this.bufferFor(snapshot.id);
      const existed = this.items.has(snapshot.id);
      const previousMetric = this.metrics.get(snapshot.id);
      const committed = this.commitView(snapshot.id, snapshot, buffer);
      this.publishMetric(snapshot.id, previousMetric, committed.metric);
      touched.add(snapshot.id);
      if (!existed) {
        this.ids = [...this.ids, snapshot.id];
        this.resortIds();
      }
    }

    for (const sample of frame.samples) {
      const view = this.items.get(sample.id);
      if (view === undefined) {
        continue;
      }
      const buffer = this.bufferFor(sample.id);
      let added = 0;
      for (const point of sample.points) {
        if (point.t <= buffer.lastT) {
          continue;
        }
        buffer.points.push(point);
        if (ConsoleStore.isNumeric(point)) {
          buffer.numeric += 1;
        }
        buffer.lastT = point.t;
        added += 1;
      }
      if (added === 0) {
        continue;
      }
      const trimmed = this.trimBuffer(buffer);
      const previousMetric = this.metrics.get(sample.id);
      const committed = this.commitView(sample.id, view.snapshot, buffer);
      this.publishMetric(sample.id, previousMetric, committed.metric);
      appended.push({ id: sample.id, points: sample.points.slice(sample.points.length - added), reset: trimmed });
      touched.add(sample.id);
    }

    let membershipChanged = false;
    if (frame.removed.length > 0) {
      const removedSet = new Set(frame.removed);
      for (const id of frame.removed) {
        this.items.delete(id);
        this.seriesBuffers.delete(id);
        this.metrics.delete(id);
      }
      this.ids = this.ids.filter((id) => !removedSet.has(id));
      membershipChanged = true;
    }

    for (const entry of appended) {
      const bucket = this.seriesListeners.get(entry.id);
      if (bucket !== undefined) {
        for (const listener of bucket) {
          listener(entry.points, entry.reset);
        }
      }
    }

    if (frame.ports !== null) {
      this.ports = frame.ports;
      this.notify(this.portListeners);
    }

    if (frame.host !== null) {
      const grown = [...this.host.series];
      for (const point of frame.host.points) {
        if (point.t <= this.hostLastT) {
          continue;
        }
        grown.push(point);
        this.hostLastT = point.t;
      }
      if (grown.length > MAX_HOST_POINTS) {
        grown.splice(0, grown.length - MAX_HOST_POINTS);
      }
      this.host = { cpuPercent: frame.host.cpuPercent, memoryBytes: frame.host.memoryBytes, series: grown };
      this.notify(this.hostListeners);
    }

    for (const id of touched) {
      const bucket = this.itemListeners.get(id);
      if (bucket !== undefined) {
        this.notify(bucket);
      }
    }
    if (membershipChanged) {
      this.notifyIds();
    }
    this.replaceHealth(frame.health);
    this.anomalies = frame.anomalies;
    this.checks = frame.checks;
    if (frame.anomalyChanged) {
      this.anomaliesAt = frame.generatedAt;
      this.notify(this.anomalyListeners);
    }
    this.rebuildSummary();
    this.bumpFrame();
  }
}
