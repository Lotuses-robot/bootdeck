export type ItemFamily = 'adopted' | 'managed';

export type ItemSource =
  | 'run-key'
  | 'run-once-key'
  | 'startup-folder'
  | 'logon-task'
  | 'auto-service'
  | 'managed';

export type ExpectedState = 'should-run' | 'should-stop';
export type ObservedState = 'running' | 'stopped' | 'unknown' | 'disabled' | 'enabled';
export type AutostartToggle = 'enable' | 'disable';
export type Provenance = 'third-party' | 'microsoft' | 'unknown';
export type SnapshotView = 'notable' | 'all';
export type ServicePhase = 'idle' | 'starting' | 'running' | 'stopping' | 'exited' | 'failed';
export type RunIdentity = 'user' | 'restricted' | 'low' | 'elevated';
export type SupervisionMode = 'supervised' | 'detached';
export type TemplateKey = 'background' | 'gui' | 'admin' | 'sandbox';
export type ActionName = 'start' | 'stop' | 'restart';

export type AttributionKind =
  | 'direct'
  | 'service-host'
  | 'shared-host'
  | 'launcher'
  | 'port-unverified'
  | 'unavailable'
  | 'external'
  | 'none';

export interface CapabilityFlags {
  readonly enable: boolean;
  readonly disable: boolean;
  readonly start: boolean;
  readonly stop: boolean;
  readonly restart: boolean;
  readonly readOnly: boolean;
  readonly elevatedRequired: boolean;
  readonly startHint?: string | null;
  readonly stopHint?: string | null;
}

export interface PortObservation {
  readonly port: number;
  readonly address: string;
  readonly pid: number;
  readonly protocol: 'tcp' | 'udp';
  readonly processName: string | null;
}

export interface ProcessObservation {
  readonly pid: number;
  readonly name: string;
  readonly cpuSeconds: number | null;
  readonly workingSetBytes: number;
  readonly startedAtTicks: number | null;
  readonly commandFingerprint: string;
}

export interface ItemDefinitionSnapshot {
  readonly label: string;
  readonly projectId: string | null;
  readonly command: string | null;
  readonly executablePath: string | null;
  readonly executableResolved: boolean;
  readonly sourceDetail: string;
  readonly args?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
}

export interface ItemObservationState {
  readonly observed: ObservedState;
  readonly reason: string | null;
  readonly lastObservedAt: number | null;
  readonly stale: boolean;
  readonly inferred: boolean;
}

export interface ServiceExitState {
  readonly code: number | null;
  readonly at: number;
  readonly lastLines: readonly string[];
}

export interface SupervisedServiceState {
  readonly phase: ServicePhase;
  readonly identity: {
    readonly pid: number;
    readonly startedAtTicks: number;
    readonly commandFingerprint: string;
  } | null;
  readonly exit: ServiceExitState | null;
  readonly reason: string | null;
  readonly pid: number | null;
  readonly endedBy: 'requested' | 'unexpected' | null;
}

export interface AttributionSummary {
  readonly kind: AttributionKind;
  readonly detail: string | null;
}

export interface AutostartTarget {
  readonly scope: 'current-user' | 'machine';
  readonly keyKind: 'Run' | 'Run32' | 'StartupFolder' | 'StartupFolder32' | 'ScheduledTask';
  readonly entryName: string;
  readonly taskPath: string | null;
}

export type AnomalyKind =
  | 'startup-failed'
  | 'expected-running-but-stopped'
  | 'attributed-process-gone'
  | 'port-conflict'
  | 'collection-degraded';

export interface AnomalyEntry {
  readonly id: string;
  readonly label: string;
  readonly kind: AnomalyKind;
  readonly detail: string;
  readonly port: number | null;
}

export type AnomalyCheckResult = 'clear' | 'firing' | 'unknown';

export interface AnomalyCheck {
  readonly kind: AnomalyKind;
  readonly label: string;
  readonly description: string;
  readonly count: number;
  readonly result: AnomalyCheckResult;
}

export interface ManagedItemSnapshot {
  readonly id: string;
  readonly family: ItemFamily;
  readonly source: ItemSource;
  readonly provenance: Provenance;
  readonly definition: ItemDefinitionSnapshot;
  readonly capabilities: CapabilityFlags;
  readonly expected: ExpectedState;
  readonly observation: ItemObservationState;
  readonly revision: number;
  readonly processes: readonly ProcessObservation[];
  readonly ports: readonly PortObservation[];
  readonly attribution: AttributionSummary;
  readonly autostartTarget: AutostartTarget | null;
  readonly enabled: boolean | null;
  readonly sampleCount: number;
  readonly service: SupervisedServiceState | null;
  readonly identity: RunIdentity | null;
  readonly supervision: SupervisionMode | null;
  readonly templateKey: TemplateKey | null;
  readonly outputAvailable: boolean;
  readonly startWithController: boolean;
  readonly anomalies: readonly AnomalyEntry[];
}

export interface SamplePoint {
  readonly t: number;
  readonly cpuPercent: number | null;
  readonly memoryBytes: number | null;
  readonly gap: boolean;
}

export interface HostSeriesSnapshot {
  readonly cpuPercent: number | null;
  readonly memoryBytes: number | null;
  readonly series: readonly SamplePoint[];
}

export interface HostSeriesAppend {
  readonly cpuPercent: number | null;
  readonly memoryBytes: number | null;
  readonly points: readonly SamplePoint[];
}

export interface SnapshotItem extends ManagedItemSnapshot {
  readonly series: readonly SamplePoint[];
}

export interface OutputLine {
  readonly seq: number;
  readonly stream: 'stdout' | 'stderr' | 'marker';
  readonly text: string;
  readonly at: number;
}

export interface OutputPage {
  readonly id: string;
  readonly lines: readonly OutputLine[];
  readonly cursor: number;
  readonly dropped: number;
  readonly capacity: number;
}

export type BootStatus =
  | 'unknown'
  | 'not-registered'
  | 'registered-and-elevated'
  | 'registered-but-unelevated'
  | 'registered-elsewhere';

export interface BootSnapshot {
  readonly status: BootStatus;
  readonly taskPath: string;
  readonly taskName: string;
  readonly taskFullName: string;
  readonly taskPresent: boolean;
  readonly registeredByThisInstall: boolean;
  readonly installId: string | null;
  readonly taskInstallId: string | null;
  readonly runLevel: string | null;
  readonly highestRunLevel: boolean;
  readonly logonTrigger: boolean;
  readonly interactivePrincipal: boolean;
  readonly principalMatchesUser: boolean;
  readonly actionMatches: boolean;
  readonly taskEnabled: boolean | null;
  readonly controllerElevated: boolean;
  readonly integrityLevel: string;
  readonly anomalous: boolean;
  readonly detail: string;
  readonly remedy: string;
  readonly checkedAt: number | null;
  readonly error: string | null;
}

export interface ReapingHealth {
  readonly available: boolean;
  readonly jobCreated: boolean;
  readonly killOnClose: boolean;
  readonly assignedProcesses: number;
  readonly lastError: string | null;
}

export interface HealthSnapshot {
  readonly status: 'ok' | 'degraded' | 'failing';
  readonly hostStatus: string;
  readonly hostPid: number | null;
  readonly hostRestarts: number;
  readonly samplingCycles: number;
  readonly lastFastSampleAt: number | null;
  readonly lastMediumSampleAt: number | null;
  readonly lastSlowSampleAt: number | null;
  readonly lastError: string | null;
  readonly capabilities: {
    readonly elevated: boolean;
    readonly user: string;
    readonly writableScopes: readonly string[];
  };
  readonly boot: BootSnapshot;
  readonly reaping: ReapingHealth;
  readonly gaps: {
    readonly fast: boolean;
    readonly medium: boolean;
    readonly slow: boolean;
  };
}

export interface SnapshotResponse {
  readonly generatedAt: number;
  readonly revision: number;
  readonly view: SnapshotView;
  readonly totalItems: number;
  readonly health: HealthSnapshot;
  readonly host: HostSeriesSnapshot;
  readonly items: readonly SnapshotItem[];
  readonly ports: readonly PortObservation[];
  readonly anomalies: readonly AnomalyEntry[];
  readonly checks: readonly AnomalyCheck[];
}

export interface ItemSampleAppend {
  readonly id: string;
  readonly points: readonly SamplePoint[];
}

export interface IncrementalFrame {
  readonly generatedAt: number;
  readonly revision: number;
  readonly view: SnapshotView;
  readonly changed: readonly ManagedItemSnapshot[];
  readonly removed: readonly string[];
  readonly samples: readonly ItemSampleAppend[];
  readonly host: HostSeriesAppend | null;
  readonly ports: readonly PortObservation[] | null;
  readonly health: HealthSnapshot;
  readonly anomalies: readonly AnomalyEntry[];
  readonly checks: readonly AnomalyCheck[];
  readonly anomalyChanged: boolean;
}

export interface Receipt {
  readonly id: string;
  readonly action: string;
  readonly accepted: boolean;
  readonly detail: string;
  readonly at: number;
  readonly revision: number;
  readonly code?: string | null;
}

export interface ManagementResult {
  readonly id: string;
  readonly action: 'start' | 'stop' | 'restart' | 'delete';
  readonly accepted: boolean;
  readonly code: string | null;
  readonly detail: string;
  readonly identity: {
    readonly pid: number;
    readonly startedAtTicks: number;
    readonly commandFingerprint: string;
  } | null;
  readonly exitCode: number | null;
}

export interface ResolvedCommand {
  readonly commandLine: string;
  readonly executablePath: string;
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
  readonly templateKey: TemplateKey | null;
}

export interface ManagedDraft {
  readonly id: string;
  readonly label: string;
  readonly projectId: string | null;
  readonly executablePath: string;
  readonly args: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly startWithController: boolean;
  readonly identity: RunIdentity;
  readonly supervision: SupervisionMode;
  readonly disabled: boolean;
}

export interface DecisionBody {
  readonly ok?: boolean;
  readonly confirmationRequired?: boolean;
  readonly command?: ResolvedCommand | null;
  readonly errors?: readonly string[];
  readonly running?: boolean;
  readonly stopped?: boolean;
  readonly deleted?: string;
}
