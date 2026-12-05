# bootdeck architecture

## 1. Positioning and boundaries

bootdeck（启动控制器）is a local web console running on a single Windows desktop machine. It serves the only user — the owner of that machine — and answers one daily question: *what is starting by itself at boot, how much resource is it using, and can I stop it or bring it back up from here?*

The system works as a resident controller process plus a browser frontend. The controller process launches managed services and supervises supervised services: it starts each service as an independent child process and owns the lifecycle and output of supervised services, so "seeing state" and "changing state" happen in one place without depending on an external daemon.

The long-term goal is to evolve into a whole-machine status aggregation panel, so **state collection and observation are designed and layered as a first-class responsibility**: the collection layer, state model, and push channel have their complete shape from the start. Future observation targets (disks, scheduled-task health, containers, WSL distributions) are added as adapters in the collection layer rather than reshaping the architecture.

The current stage explicitly does **not** do the following:

- Manage start-type changes for system-level Windows services (read and display only).
- Modify scheduled-task triggers, actions, or run identities; only toggle the enabled state of logon-triggered tasks.
- Manage containers, WSL distributions, or Docker resources.
- Support multiple users, remote access, or multi-machine clusters.
- Provide alerts, notifications, or report export.
- Introduce a UI component library or chart library.

## 2. Privilege and startup model

The user requires machine-wide capabilities: writing HKLM autostart entries, registering itself and toggling logon-triggered scheduled tasks, and reading the paths and command lines of arbitrary processes. Performing these actions individually triggers UAC every time. Per-action authorization is simply infeasible in resident form — a controller that normally runs silently cannot stop midway and wait for someone to click "Yes"; the number of dialogs is only the surface symptom of this contradiction.

The approach is to trade **one** elevation point for prompt-free operation thereafter: register a scheduled task that runs with highest privileges and a logon trigger, and let it start the controller process. The controller thereby obtains an administrator token, and all subsequent operations run under that same token.

Key properties that follow:

- **Elevation happens at registration, not at runtime.** Registration needs one UAC confirmation; every logon start and every operation afterwards needs none.
- **When the task is not registered, the system runs degraded rather than pretending to succeed.** The controller starts with its current privileges; it can read most autostart sources, but writing HKLM, toggling tasks that require elevation, and reading other users' processes are denied. The state model then marks "capability" as a visible attribute, the UI disables unavailable operations and shows registration guidance instead of letting operations fail silently.
- **De-elevation cannot happen silently.** The controller probes its own token at startup and records the result in the state model; if the task is registered but the controller was started without elevation, that is treated as an anomaly and shown prominently, so the user does not believe they are operating as administrator.
- The scheduled task only launches; it does not supervise. After a controller crash, the task's restart policy recovers it; supervision inside the process is the execution layer's own responsibility.

**Why a scheduled task and not a Windows service.** Services run in session 0, isolated from the user's interactive session: they cannot naturally become the parent of processes in the user session, nor launch things in the post-logon desktop context that depend on user environment variables, while nearly every managed object belongs to the user session. A logon-triggered scheduled task provides exactly the needed properties — highest privileges, after user logon, in the user session context, starting an ordinary desktop process. It is also the only elevation entry point that needs no third-party component.

This raises a question that must be decided explicitly: **under what identity managed child processes run.** By default, a child process inherits the caller's token as-is, including integrity level and elevation state — an elevated controller calling `CreateProcess` gets an elevated child. Default inheritance would make a development server launched with `npm run dev` run as administrator, giving any build script it executes machine-wide write access. Pinning every service to a restricted token is not a universal answer either: a Chromium-based Electron 33 application cannot spawn Chromium's GPU and renderer child processes under a restricted token; the log shows `GPU process launch failed: error_code=49` and `FATAL:gpu_data_manager_impl_private.cc(423)] GPU process isn't usable. Goodbye.`, the process exits, and the window never opens. Run identity is therefore tiered by purpose, and every definition explicitly chooses one tier.

There are four run identities, chosen explicitly by the definition:

- **普通用户 (standard user)**: duplicate the process token of the interactive shell in this session (explorer.exe) as a primary token and create the child with `CreateProcessWithTokenW`. The shell token is the filtered token the user gets when double-clicking a program: Medium integrity, Administrators group deny-only, and only the five privileges retained by UAC filtering by default (SeChangeNotify, SeIncreaseWorkingSet, SeTimeZone, SeShutdown, SeUndock). In the reference environment, the duplicated token matches the shell token item by item across all group SIDs, group attributes, and privileges, and child behavior matches a user double-click. GUI and Electron applications use this tier. A console-subsystem child in this tier does not inherit the caller's console: `CreateProcessWithTokenW` gives it a new one, so creation passes `CREATE_NO_WINDOW` to keep that console windowless; GUI-subsystem programs are unaffected and still show their windows.
- **受限 (restricted)**: derive a new token with `CreateRestrictedToken` using `DISABLE_MAX_PRIVILEGE` and the deny-only flag for the Administrators group; write Medium integrity with `SetTokenInformation(TokenIntegrityLevel)`; create with `CreateProcessAsUserW`. This path is verified in the reference environment and is used for windowless background services. It strips all privileges, including SeChangeNotifyPrivilege, so it is not used for Chromium/Electron applications. The derived token's default DACL grants full access to the current user, SYSTEM, and Administrators, because `CreateRestrictedToken` inherits the elevated token's default DACL, which grants the Administrators group while the restricted token holds that group deny-only; without this rewrite, kernel objects created under the token (anonymous pipes, for example) deny access to the token itself and `CreatePipe` fails with Win32 error 5.
- **低权限 (low integrity)**: on top of the restricted token, set integrity to Low; used for entries needing extra write protection.
- **管理员 (administrator)**: the controller's own High token, created with `CreateProcessAsUserW` under its own token; used for services that genuinely need machine-wide rights.

The standard-user tier uses a different creation API from the other three because of the privilege shape of the local token: the controller's scheduled-task token does not contain SeAssignPrimaryTokenPrivilege (`AdjustTokenPrivileges` fails with 1300 when enabling it), `CreateProcessAsUserW` with an external token therefore fails with 1314, and creating with its own token fails with error 5 because it lacks FILE_GENERIC_EXECUTE on the target executable; `CreateProcessWithTokenW` only requires SeImpersonatePrivilege, which the controller token holds and has enabled, and is verified to work. When duplicating the shell token as primary, the `DuplicateTokenEx` access mask must include `TOKEN_ADJUST_DEFAULT` and `TOKEN_ADJUST_SESSIONID`: `CreateProcessWithTokenW` writes the token's session id, and without these two masks it fails with ERROR_ACCESS_DENIED (5), proven with a seven-case parameter matrix and unrelated to the explicit desktop, logonFlags, standard handle inheritance, or the environment block. Apart from this API and the explicit desktop, the supervised form (create suspended, assign and verify the job, resume the thread, pipe output back) is identical to the other three tiers.

A child in the standard-user tier must specify the user's interactive desktop (`WinSta0\Default`). A controller launched by a scheduled task lives in the service window station; a GUI child placed there stalls or exits silently, and the interactive desktop is a necessary condition for it to work. A headless Chromium-based browser launch was tested on that desktop in the same shape as the product (create suspended, assign and verify the job, resume the thread): the main process and the GPU, renderer, and utility children all spawned normally (Untrusted, Low, and Medium integrity), the DevTools endpoint responded, stderr came back through the pipe, and the chain matched the other tiers except for the creation API and the explicit desktop.

When the controller runs degraded without elevation, its own token is exactly the token the user gets when starting an ordinary program; the standard-user tier uses it directly.

Rejected option: **use the UAC linked token of the controller process token (`TokenLinkedToken`).** In the production form launched by the scheduled task, the linked token is a SecurityIdentification-level impersonation token, and the kernel refuses to duplicate it into a primary token with any parameter combination (error 1346), proven by matrix; that route only works in interactive elevation (such as manually choosing "Run as administrator") and cannot be the token path for a resident controller.

Rejected option: **copy from the High token and only lower the integrity level to impersonate a standard user.** The resulting token still has the Administrators group enabled, is not equivalent to the token the user gets from double-clicking a program, and grants applications write access that does not exist in the double-click context, widening the elevation surface. An approximation built by removing privileges according to LUAFILTER semantics (Administrators deny-only, five default privileges retained, Medium) matches the double-click token item by item in groups and privileges, but the token metadata still marks it as a full token (ElevationType=Full; the double-click token is Limited); Chromium-based browsers started with it report OpenProcess access denied during the crashpad stage and exit without spawning any child, so it is not equivalent in practice and is not used as a fallback.

When the standard-user tier cannot obtain a filtered token (no usable interactive shell in the session, or the shell token itself is unfiltered — UAC disabled or a built-in administrator account, for example), startup is explicitly refused with a reason, never falling back to modifying a high token and never silently switching to another identity. The shell process is discovered natively: prefer the process owning `GetShellWindow`; when that window is unavailable, enumerate a process snapshot for explorer.exe in the same session; when multiple exist in the session, take the lowest pid. If neither path finds a same-session shell, the rule above applies: explicit refusal.

The cost must be counted in the architecture: the execution layer therefore includes a clearly bounded segment of P/Invoke native code that carries token duplication, filtering, process creation, and desktop specification; no configuration switch can replace it. Run identity and supervision are declared explicitly by the definition and reflected in capability declarations, not hidden in launch code.

Registering and unregistering the scheduled task is the means to implement this model; its specific commands and parameters are outside the boundary of this document.

## 3. Processes and module layout

The controller is one process that launches child processes and supervises the supervised ones among them; it is not a background daemon. Internally it is layered by responsibility, with dependencies pointing one way toward lower layers.

```mermaid
flowchart TD
    UI["UI<br/>React SPA / sparkline canvas"]
    API["HTTP API<br/>REST + incremental push"]
    MODEL["State model<br/>managed objects / observation snapshots / capabilities"]
    COLLECT["Collection layer<br/>adapters and sampling schedule"]
    EXEC["Execution layer<br/>launch, supervision, start/stop and rewrite"]
    CONFIG["Configuration store<br/>definitions, projects, settings"]
    HOST["Persistent PowerShell host<br/>registry / services / scheduled tasks / processes"]
    OS["Windows"]

    UI -->|commands| API
    API -->|incremental subscription| MODEL
    API --> EXEC
    API --> CONFIG
    MODEL --> CONFIG
    MODEL --> COLLECT
    EXEC --> MODEL
    EXEC -->|managed| CHILD["Managed child process<br/>run identity / supervision"]
    COLLECT --> HOST
    EXEC --> HOST
    HOST --> OS
```

**UI**: static build output served by the controller process. It consumes only incremental frames and command receipts and holds no business rules. The page set is a multi-route application with a left navigation bar and separate sections; details of navigation and business panels are in "Interface navigation" below.

**HTTP API**: the only external boundary. It validates token and origin, accepts managed service definitions from loopback clients, translates commands into calls to the execution layer, and organizes state-model changes into incremental frames. It knows nothing about Windows.

**State model**: merges "definitions" (from the configuration store) and "observations" (from the collection layer) by managed object into a single view, and records each object's runtime state, latest error, child output, and currently available capabilities. It is the single source of truth between the UI and the rest of the modules.

**Collection layer**: schedules adapters by sampling tier and produces normalized observations; it is read-only and does not change the system. Adapters do not reference each other; a new observation source adds only an adapter and registers it at the assembly point.

**Execution layer**: launches managed objects, supervises supervised objects and captures output, enables and disables adopted items, and disposes of port owners. It is the only module that changes system state; all destructive operations are concentrated here for auditability. Managed objects run as independent child processes, so the execution layer is also the supervisor of supervised child processes; the form is described under "Managed child processes" below.

**Configuration store**: persistence and validation of definitions, projects, and settings. Single writer, atomic replacement on disk, refuses to start on corruption and preserves the original file. Configuration and runtime state are stored separately: configuration is readable and versionable text; sample series are pure runtime data and do not go into the configuration file. Manual editing of the configuration file is allowed — it is the only form the user can directly inspect and back up — so startup validation must locate errors to specific entries and preserve the original file, rather than rejecting everything or partially loading.

**Persistent PowerShell host**: a long-lived child process that speaks a JSON-lines protocol over standard streams and carries all native adapters. It keeps modules loaded and the session established for its lifetime, so repeated queries pay only the cost of the query itself, not process startup and module import.

The payoff of the hot host is quantifiable: after warm-up, each sequential round trip has a median of 15.6 ms (min 12.7, max 44.8), where the first command includes startup at 303.6 ms; spawning a fresh `pwsh -NoProfile -Command …` for every call costs 358.7 ms per call. The hot host saves about 23× per round trip, and the first command alone is enough to repay its own startup cost.

Dependency direction rules:

- Higher layers depend only on lower layers; outside the direction `UI → API → (state model / execution layer / configuration store) → collection layer / host` there are no reverse references.
- **No global singletons.** Configuration store, collector, supervisor, and host client are passed as constructor arguments; the same module can be instantiated twice against different configurations (in tests, for example). Modules hold no mutable state across instances.
- **Dependency assembly happens only at the entry point.** Only the process entry constructs real dependencies and wires the graph; other modules know nothing about assembly beyond "the few objects they depend on". No file outside the entry imports the entry module.

Entry assembly has a fixed order determined by dependencies rather than flow preference:

```mermaid
flowchart LR
    A["Load configuration<br/>refuse to start on failure"] --> B["Probe token and capabilities"]
    B --> C["Start persistent host<br/>warm up modules"]
    C --> D["Assemble collector and execution layer"]
    D --> E["First state-model snapshot<br/>cold-start inventory"]
    E --> F["Bind loopback address<br/>start serving"]
    F --> G["Converge to desired state<br/>launch managed objects"]
```

Each step provides a prerequisite the next step cannot obtain itself: capability probing must precede collection because the collector uses it to decide which sources are readable; the host must precede collection because adapters are bound to the host; the first snapshot must precede serving because the UI's first request must not see an empty state; convergence comes last because the side effect of launching services should not block console availability.

### Interface navigation

The interface is a left navigation bar plus a right content area. The navigation bar lists functional sections; each section is an independent route rather than an anchor within one page: a section can therefore be split into its own page or sub-application, and navigation only needs to add or remove a route without rewriting navigation logic.

The sections are, in order: **状态监测 (Status monitoring)** (host overview and resource ranking, port lookup, anomaly summary), **启动项 (Startup entries)** (managed and system startup entries), **计划任务 (Scheduled tasks)**, and **设置 (Settings)**; 计划任务 and 设置 are implemented routes with their own pages. There is no 日志 (Logs) section in this stage. Adding a section does not change the routes of existing sections.

Sections share the same incremental state and the same object store; switching navigation does not rebuild subscriptions or trigger re-collection.

**The anomaly view aggregates objects currently in an anomalous state and presents them separately from the full list.** The anomaly conditions included are: startup failure; a supervised object expected to run but not running, or whose attributed process has disappeared; controller or collection degradation; a port held by at least two non-system processes attributed to different objects. A single unattributed process does not by itself make a port an anomaly. Selecting an entry in the summary jumps to that object's details, so it is an entry point into the list, not a second copy of it. The value of a status console is pointing out what is wrong; restating what already exists has no value. Every anomaly is derived from observations already collected; the summary introduces no new sampling.

**The list expresses object status with one merged status badge.** Presenting observed state and autostart state in separate columns would say the same thing twice and force the user to join two columns mentally; merged, one badge gives the conclusion — 正在运行 (running) / 已停用 (disabled) / 启动失败 (startup failed) / 状态未知 (unknown), for example. Management actions occupy their own column; clicking opens the object's detail panel, while the list itself presents only conclusions and resource numbers.

### Managed child processes

Managed services always run as independent child processes and are never loaded into the controller process. In addition to run identity, every definition explicitly chooses its **supervision** mode, which determines the lifecycle relationship between the process and the controller.

**受监督 (supervised)**: the execution layer creates the process suspended under the identity and creation API chosen in Section 2, assigns it to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, verifies it is in the job, resumes the thread, and pipes stdout and stderr back to the controller. These child processes stop when the controller exits; the mechanism is in Section 6. Windowless background services use this mode; recovery at the next logon is expressed by the entry's own "start with controller" setting. All four tiers share this form; individual tiers only need an explicit interactive desktop, as described in Section 2.

**独立 (detached)**: no Job Object is created and standard streams are not captured. The process keeps running after the controller exits, and its lifecycle belongs to the user — closing a GUI window is normal behavior, the controller does not record it as an anomaly and does not restart it automatically. Detached entries have no captured output; their observations come from process attribution and ports. Process attribution for detached objects follows the same rules as external processes: exact image path equality, and for scripts the command line and process tree; after a controller restart, leftover processes are reclaimed by the same rules. An instance pre-check runs before startup: if an instance of the same image already exists (for scripts, judged by the script path in the command line), covering both detached processes left by the previous run and instances started manually by the user, startup is refused with the instance pid, preventing the same program from being launched twice. On stop, the execution layer still verifies the attributed process identity and startup-time fingerprint before terminating, and does not reuse a job handle.

The controller is therefore a supervisor for supervised objects and a launcher for detached objects. A supervised service crash produces only a service event (with exit code and final output), not a controller failure; other services and the console are unaffected.

**Rejected option: let supervised child processes keep running after the controller exits.** Orphan processes still hold ports and handles; the next start fails because the port is occupied, and the failure points to a parent that no longer exists, leaving the user unable to locate it. This is the same class of failure as "the same service launched twice" in Section 7. The detached mode is an explicit choice: the entry declares at registration that its lifecycle belongs to the user, and the controller therefore assumes no reclamation.

**Rejected option: execute inside the controller process.** It saves the process boundary and token construction, at the cost that one service crash takes down the supervisor and all other services, and all services share the controller's own token — in an elevated session, that effectively gives every registered service administrator rights. Neither is acceptable, so it is not used.

### Output capture

Every supervised managed service holds a line ring buffer of fixed capacity. The writer drops the oldest line when the ring is full; the reader takes new lines by cursor. Buffer capacity is constant, so memory use does not grow with service output. Detached entries do not capture standard streams and therefore have no output buffer; all four supervised tiers pipe output back regardless of run identity.

Bursty output neither backpressures the service process nor accumulates without bound: when lines added within one sampling cycle exceed that cycle's budget, the buffer keeps only the newest part and inserts a truncation marker into the stream telling the user how many lines were dropped. Blocking a service's standard streams would turn a chatty service into a stuck one, so backpressure applies only to the buffer, never to the child process.

Captured output is runtime data, the same class as sample series in Section 5; it exists only in the in-memory state model and is not written to the configuration file. Restarting the controller clears past output. The configuration file stores service definitions, not their output.

### Group operations

The managed view provides start, stop, and restart for all grouped objects. Every group operation returns per-item results and never collapses them into a single success or failure: during a group start several services launch at once and partial failure is a normal result, and the user needs to see which item failed and why; compressing it into an overall failure makes the other successful items look broken, while compressing it into an overall success hides real faults. A group operation is therefore only a concurrent wrapper around per-item operations, with exactly the same result semantics as a single operation.

## 4. Managed object model

Two families share one object abstraction:

- **接管型 (adopted)**: the operating system's own autostart entries — registry Run/RunOnce, startup folders, logon-triggered scheduled tasks, auto-start services. The controller mirrors their presence and enabled state, and changes system behavior for some of them through enable/disable, but **does not move or rewrite the original entries**. The original artifacts always stay in place, so adoption is reversible: after the controller is removed, the system returns to its pre-adoption state.
- **托管型 (managed)**: services registered in the web UI, carrying an absolute executable path, arguments, working directory, environment, prerequisites, run identity, supervision, and start-with-controller. The execution layer launches them as independent child processes; the lifecycle form is in Section 3.

**The writable range for adopted items differs by entry class.** Registry Run, startup folders, and logon-triggered scheduled tasks can be enabled/disabled; scheduled-task toggling requires elevation and is recorded per task; Windows service start types remain read-only at this stage. The distinction follows the semantics of the state itself: a scheduled task has an independent enabled state exposed directly by Task Scheduler, and toggling it does not touch other objects; a service's start type is interwoven with dependency chains, shared hosts, and the startup order of other services, and changing it is a system-level reconfiguration.

The unified abstraction has only four things at the conceptual level: **identity**, **family and source**, **capability**, and **observation**. Identity is stable within an installation cycle and can be rebuilt (derived from the natural key of family and original source), so restarting the controller does not misalign historical series. Capability declares "how an object can be operated" — adopted items give enable/disable by entry class, managed items give start/stop/restart — and both UI and API branch on capability rather than family.

**Observation is backed by process attribution, and the attribution result is visible to the UI.** An object's performance series is not a by-product of "finding a process by name": the state model maps process snapshots to each object, and attribution uses process identity as its sole basis; the rules are in Section 5. The `attribution` field in the snapshot records the class and reason for this round's attribution — whether the process came from direct match, service host, shared host, launcher directory, or no attribution at all. The UI therefore distinguishes "this object has no process" from "this object's data cannot be attributed or is invisible" without guessing from an empty process list. Process identity remains pid + start time + fingerprint; attribution only decides which processes count toward the object and does not change identity determination.

**Ports are observed passively and are not part of registration.** Managed objects do not declare ports; liveness of supervised objects is determined by the process identity held by the execution layer, and detached objects are claimed by the attribution rules in Section 3, with reasons and costs in Section 6. Listening ports are obtained passively as observations: the medium tier's port table is merged into each object by attributed process, so which ports an object holds is discovered, not configured. Ports are a health signal, not a liveness criterion: an object with a listening port is healthy, and a process listening on no port is not a failure — a service does not have to listen.

**Project grouping** is expressed as an attached attribute: an object may carry a project reference, and a project itself describes only a directory and display information. Grouping does not enter the object's own identity and does not change operation semantics, so an object can have no project, and deleting a project does not invalidate the object. A launch script is a managed object carrying a project reference; it does not need a separate fifth model.

### Launch templates

Every managed definition stores two real configurations: **run identity** (普通用户 / 受限 / 低权限 / 管理员 — standard user / restricted / low integrity / administrator) and **supervision** (受监督 / 独立 — supervised / detached), with semantics in Sections 2 and 3. **随控制器启动 (start with controller)** is a third independent switch available under both supervision modes and does not participate in template determination.

**Templates in the interface are derived labels and are never stored.** Four of the eight combinations of the two configurations have names:

| Run identity | Supervision | Template |
| --- | --- | --- |
| 受限 (restricted) | 受监督 (supervised) | 后台服务 (backend service) |
| 普通用户 (standard user) | 独立 (detached) | GUI 应用 (GUI application) |
| 管理员 (administrator) | 受监督 (supervised) | 管理员服务 (administrator service) |
| 低权限 (low integrity) | 受监督 (supervised) | 低权限沙箱 (low-integrity sandbox) |

The remaining four combinations are equally valid, and the label shows 自定义 (custom). The template selector only fills in shortcuts; after changing the configuration below, the name is derived again from this table, and returning to a matching combination restores the corresponding template name. The determination is implemented in one place, and the label neither enters the persistence format nor the object identity.

When reading definitions in the old format, `requiresElevation` maps to administrator, `lowIntegrity` maps to low integrity, and everything else maps to restricted; supervision becomes supervised. Such definitions therefore fall into 后台服务 (backend service).

Every object carries both an **expected state** and an **observed state**. Expected state is user intent ("should start with the controller", "should be disabled"); observed state is the collection layer's measured result. Separating them lets intermediate states such as 正在启动 (starting), 启动失败 (startup failed), and 被外部改动 (changed externally) be expressed truthfully without writing intent into observation. Operations have only one semantic — change the expected state — and the execution layer drives it toward observed state; when convergence fails, the expected state is retained with the reason recorded so the user can retry or abandon. **A detached object's expected state records only the most recent start request and does not constitute a continuous convergence target**: a process exiting after startup does not trigger relaunch and does not produce a "should be running but is not" anomaly, because its lifecycle belongs to the user; convergence rules for supervised objects are unchanged.

The observed state of managed objects forms a closed loop; adopted items reuse the simplified form of "enabled / disabled / unknown":

```mermaid
stateDiagram-v2
    state "未启动 (not started)" as NotStarted
    state "等待依赖 (waiting for dependencies)" as WaitingDeps
    state "启动中 (starting)" as Starting
    state "运行中 (running)" as Running
    state "启动失败 (start failed)" as StartFailed
    state "状态未知 (unknown)" as Unknown

    [*] --> NotStarted
    NotStarted --> WaitingDeps: expected running / prerequisite not ready
    WaitingDeps --> Starting: prerequisite ready
    NotStarted --> Starting: expected running
    Starting --> Running: child process alive
    Starting --> StartFailed: exit or timeout
    Running --> NotStarted: expected stop / child exit
    StartFailed --> WaitingDeps: expected state remains running
    Running --> Unknown: observation interrupted
    Unknown --> Running: observation recovered
    Unknown --> NotStarted: exit confirmed
```

All decision conditions in the diagram come from the invariants in Section 6: entering 运行中 (running) requires the child process identity held by the execution layer to be alive; entering 状态未知 (unknown) comes from a collection gap rather than process death; leaving 运行中 (running) requires a change in expected state or confirmation that the child process identity has disappeared. State transitions are computed by the state model, performed by the execution layer, and only rendered by the UI.

**Expansion toward future observation objects** relies on separating "things that can be operated" from "things that can be observed": observations produced by the collection layer are placed by object identity; an observation source can either add attributes to existing objects (for example, port occupancy for registered services) or introduce read-only observed objects (runtime state of disks, containers) — the latter have identity, source, and observation but declare no operation capability, so they fall into the same view automatically without changing the model shape. This stage implements no read-only observed objects.

## 5. Collection and performance strategy

Performance budgets are set from worst-case constant cost: every query is counted into the sampling cycle at the upper bound of its measured range. The basis is the cost of Win32 access paths measured in the reference environment under these conditions: 2026-12-03, warm cache, about 402–418 processes, 7 iterations per path, executed inside a single warm `pwsh -NoProfile` session, with output piped through `Out-Null` to exclude formatting cost:

| Path | Median | Min–max |
| --- | --- | --- |
| `Get-Process -Id` (targeted) | 0.1 ms | 0.1–0.3 |
| Registry Run key read | 0.8 ms | 0.7–1.1 |
| `Get-Service -Name` (targeted) | 0.6 ms | 0.6–0.9 |
| `Get-Process` (full, 415 processes) | 8.4 ms | 7.2–9.8 |
| `Get-Process \| Select-Object Id,CPU,WorkingSet64` | 13.1 ms | 11.6–30.6 |
| `netstat.exe -ano` | 18.0 ms | 17.3–19.3 |
| `Get-Process` (full, with start time, parent pid, image path) | 61–90 ms | — |
| `Get-CimInstance Win32_Service` (`Name,ProcessId,State` only) | 25 ms | 22–28 |
| `Get-CimInstance Win32_Service` (with `DisplayName`/`StartMode`/`PathName`) | 199 ms | 187–213 |
| `Get-Service` (full, 311 entries) | 114.7 ms | 102.9–141.6 |
| `Get-CimInstance Win32_PerfRawData_PerfProc_Process` | 166.8 ms | 149.1–192.7 |
| `Get-CimInstance Win32_Process` | 201.9 ms | 131.8–245.3 |
| `Get-NetTCPConnection -State Listen` | 517.5 ms | 463.6–572.3 |
| `Get-ScheduledTask` (full, 199 entries) | 524.5 ms | 472.2–606.3 |

These numbers divide access paths into three classes. Targeted queries — `Get-Process -Id`, `Get-Service -Name`, registry Run key reads — are all under 1 ms and usable at any frequency. Full enumeration falls into two levels: the cheap level at 8–28 ms includes full `Get-Process`, the same call with property selection, the `Win32_Service` query with only `Name,ProcessId,State`, and `netstat.exe -ano`; the expensive level at 61–525 ms includes full `Get-Process` with parent pid and image path, the `Win32_Service` query including `DisplayName` or `StartMode`, full `Get-Service`, the remaining CIM queries, `Get-NetTCPConnection`, and full `Get-ScheduledTask`.

The cost of `Win32_Service` depends on the requested properties, not the query itself: with only `Name`, `ProcessId`, and `State` it takes about 25 ms; as soon as any of `DisplayName`, `StartMode`, or `PathName` is added, the whole-table query rises to about 200 ms, slower than full `Get-Service`. Service names, start types, and image paths are therefore read from the registry (`ImagePath` and `Start` values, about 37–66 ms), and CIM supplies only state and host pid. This is the second instance of "the same query name can span two cost tiers" and again shows that cost depends on the fields actually read.

Process count scales full enumeration approximately linearly, while targeted queries are largely unaffected — the 415 processes in the table are the order-of-magnitude premise for the cheap tier, and doubling the process count doubles that tier's cost. This difference means rules are drawn by cost class, not by query name.

One rule therefore runs through the collection layer: whenever a targeted path exists for a specific question, use the targeted query first. Full enumeration is performed only by the tier that owns it: the fast tier owns full `Get-Process` (the 13 ms shape in the table), the medium tier owns full service state, the process tree, and `netstat.exe -ano`, and the slow tier owns full `Get-ScheduledTask`; a tier cheaper than the owning tier must not perform that enumeration. The two slowest paths are not used at all: `Get-NetTCPConnection` is replaced by `netstat.exe -ano`, and CIM process enumeration is replaced by `Get-Process` differencing. `Get-NetTCPConnection` in the table is the most typical violation: the same port data is about 29 times slower than `netstat.exe -ano` and heavier to implement, so port discovery bypasses it. Process-tree image paths and command lines are cached by pid and start time and reused directly each round while the process has not exited; only newly appeared processes pay the read-path cost. Command lines come from `NtQueryInformationProcess` inside the host (process query limited information, one handle open per process, about 20 ms for the whole table), an order of magnitude cheaper than the same data through CIM; it is also readable for elevated processes, so it is not limited by session integrity level.

Sampling is layered by tier, and the tier is determined by "cost × freshness requirement"; what each tier collects is decoupled from whether the UI is open; only the fast tier's period switches with subscribers, as described in the budget paragraph below:

- **Fast tier (seconds)**: `Get-Process` aggregation (cumulative CPU, working set, and start time), liveness of tracked child processes.
- **Medium tier (tens of seconds)**: full service state and host process pids, process tree (parent-child relationships, start time, and image path), change detection for the registry and startup folders, refresh of the port-to-process map.
- **Slow tier (minutes or event-driven)**: full scheduled tasks, cold-start inventory rebuild, cleanup suggestions for orphan processes and stale entries.

Each tier's budget is written as a fixed number per cycle, and the idle total target is their sum: the fast tier executes one 13 ms-shape full `Get-Process` plus several targeted queries per cycle, with a budget not exceeding 30 ms; at a 1-second period this is already about 3% of one core, so the fast period is 2 seconds when idle and 1 second only when UI subscribers exist. The medium tier refreshes service state, registry service metadata, the process tree, and `netstat -ano` every ten seconds; with a warm process-tree cache (including command-line reads) the measured median is about 250 ms and the maximum about 340 ms, and the first round with a cold cache is about 400 ms, so the budget is 400 ms, about 4% of one core. The slow tier executes full `Get-ScheduledTask` (about 525 ms) every few minutes. The real performance risk is not a single query but a tier misused — putting a slow-tier query into the fast loop turns it into a continuous background load under full load. Tier definitions are centralized in the sampling scheduler; adapters only declare their cost class and do not decide frequency themselves.

The way CPU and memory are read determines the collection layer's cost ceiling: **use the cumulative processor time returned by `Get-Process` and difference it, rather than reading WMI performance counters.** A single `Get-Process` call provides both the cumulative CPU value and the working set along with the time base needed for differencing, at zero additional cost; `PerfRawData` alone costs 167 ms and must be read twice for balancing. This also eliminates WMI startup jitter, counter-name localization, and special handling of the _Total instance.

**Each sampling tier corresponds to one host-side script that returns all results for that tier in one round trip.** The value of the persistent host is realized only when batched: if each adapter sent its own request, the fixed cost of crossing the process boundary and JSON encoding/decoding would accumulate, and the warm host's savings would be eaten by protocol round trips. Writing several independent commands into stdin at once does not make them concurrent — each reply measured 81–410 ms and executes serially inside the host, slower than sequential round trips. The sampling scheduler therefore composes one PowerShell script per tier, the script performs all queries for that tier, and only one JSON object is returned; one tier pays one round trip and one serialization, saving N protocol round trips and N serializations, while the queries themselves run serially. The host maintains a result cache per query class; slow-tier data returns the previous result between refreshes without touching the system again.

**Retention is a ring buffer plus progressive downsampling.** Every managed object holds a fixed-capacity sample ring; when full, the writer merges adjacent samples at a fixed factor (preserving mean and extremes) to produce a coarser long-term series. Memory use therefore has a definite upper bound independent of runtime; long-term trend precision degrades over time, but the shape remains complete. Downsampling happens at write time, so readers always face a ready series and the frontend does no aggregation.

**Push is incremental.** The state model maintains a revision number per object; after each sampling cycle, only objects whose revision changed enter an incremental frame, and one frame merges all changes in the cycle before sending. The frontend performs local updates by object key and does not rebuild the list. Trend lines carry only new sample points in the incremental frame, appended by the canvas.

**The frontend writes once and draws once.** Received incremental frames go into a single store keyed by object identity; the store updates keys by shallow replacement, and subscribers read by the keys they care about. Trend charts do not participate in component-tree re-rendering: each canvas maintains its own copy of the sample ring, appends a point when an increment arrives, redraws only that column of pixels, and rescales the whole chart on demand. List scrolling and metric refresh therefore do not block each other, and a page with hundreds of objects does not need to rebuild the DOM every frame. The full history of a trend chart is pulled once on first connection and only increments afterwards; a page refresh rebuilds from the in-memory state model without reading disk.

**The time base is unified on the controller side.** All samples carry a sampling timestamp generated by the controller; the frontend does not derive time or align multiple series against the local clock. Cross-object comparison and alignment depend on the same time base; clock drift between browser and host would directly show up as misaligned trends in this kind of display.

**Crashes and lost connections are handled as one thing.** An abnormal exit of the host process, a parse failure of a protocol line, and a request timeout all count as "collection unavailable this round": the state model marks affected objects as observation-stale rather than observation-zero, avoiding showing a protocol failure as "all services are down". The host client restarts the host, reloads modules, and replays a degraded cold-start query; if consecutive failures in a short window exceed the threshold, it stops restarting and reports for the user to handle. Conflating "cannot read" with "read an empty value" is the most common source of error in this class of control system.

**The idle budget is explicitly defined and must be guarded.** With the browser closed there are no subscribers: incremental frames stop, the fast tier switches to the idle period and keeps only process liveness (required for supervision), the medium and slow tiers keep their cadence, and UI static assets consume nothing. In steady state the controller uses less than 5% of one CPU core, and memory is bounded by the fixed capacity of the ring buffers and does not grow with runtime — the latter is guaranteed by the ring buffer's fixed upper bound, not by periodically restarting the process.

**Port-to-object association relies on attributed process identity, not port-number matching.** The port-to-process map is derived from one `netstat -ano` result, and the medium tier merges it into the object the process is attributed to, by pid. The same port may be held simultaneously by two instances of a process with the same name (an ssh service, for example, can show two listening entries), or stolen by a new process started in the wrong order; treating them as one based only on the same port number would misjudge the latter as the object serving normally. A port is therefore counted for an object only when both the pid and the object attribution agree; otherwise it is recorded as a conflict in the anomaly view, see Section 3.

**The premise of performance series is attributing processes to objects first.** The fast tier reports only cumulative CPU and working set for all processes; it does not know which process belongs to which object. The state model maps processes to managed objects through a single channel evaluated in order, implemented in `../src/model/attribution.ts`. The channel branches by object source, and the result enters the snapshot together with its confidence, so "no data" and "data cannot be attributed" are different things in the interface.

**Attribution is determined by process identity, not by executable file name.** A rule matches when the image path is equal, or a verifiable identity relation such as parent-child or host pid exists, not when the executable file name is equal. A process name is only a file name; any interpreter can start any script under the same name: a desktop commonly runs multiple `node`, `python`, `cmd`, and `wsl` processes that belong to different objects and do different things. Grouping by name would count resources of these unrelated processes into one object, inflating the object's usage into a machine-wide number and drifting with however many same-named processes happen to be running. Therefore an attribution rule never aggregates all processes sharing an interpreter name.

Script targets (`.bat`, `.cmd`, `.ps1`, `.js`, `.py`, etc.) and interpreter images (`node`, `python`, `wsl`, `cmd`, `pwsh`, etc.) can only be bound back to the target through the command line: the script path declared by the object must appear in the process command line, or the process must be under a process tree attributed through a launcher. The interpreter name itself is not a match basis.

Attribution results and the shape of the process tree cross-check each other. When a single-instance entry (a logon scheduled task, a registry Run item, an auto-start service) matches multiple processes that are not in the same tree, it indicates unrelated instances with the same name or path; no process is claimed, and the reason is recorded as unverified. The object does not hide this judgment behind an aggregate number.

Name equality serves only as a fallback **explicitly marked unverified**: when an object has neither an image-path relation nor a parent-child relation or host pid available, it matches by name, is recorded as unverified in `attribution`, and the UI presents it differently from verified attribution. This fallback is not the default path; scenarios that can be determined by identity do not fall into it. A match based only on name or command line is likewise treated as unverified and does not enter the sample series — recording "possibly related" as "this is it" is exactly how this kind of attribution first failed.

Auto-start services locate the host process by the `ProcessId` of `Win32_Service`, not by matching process names against image paths: service names and process names often differ, and reverse-resolving process names from image paths would miss such services. Image path comes from the registry's `ImagePath` and start type from the registry's `Start` value; both are cheaper than full `Get-Service` enumeration and avoid retriggering a whole-table read through `Win32_Service`'s `StartMode`, `DisplayName`, or `PathName` properties. Service display names in the registry are often resource references of the form `@…dll,-N`, resolved through `SHLoadIndirectString`; if resolution fails, the service name is used so no empty label remains.

Services whose image path is `svchost.exe -k <group>` share a host process, and their process statistics cover all services in that host and cannot be treated as the service's own usage. Such services are marked `shared-host` and still list the host pid; their sample CPU and memory are recorded as null rather than zero: the value exists but cannot be apportioned, and filling zero would draw "shared" as "idle". If a service reports running but no host pid can be obtained, it is likewise presented as `shared-host` with a reason, never as "not running". If the host pid has a value but the process is absent from the process table, it is marked `unavailable`, which is evidence that service state and process snapshot are out of sync, not evidence that the process count is zero.

Cumulative CPU for processes running as SYSTEM fails to read in a non-elevated session; in that case the recorded CPU is null while memory is recorded normally — unreadable and idle are two different things, the former expressed by null and the latter by 0. Memory comes from the working set and is almost always readable, so service series still have a memory curve in a non-elevated session.

Launcher-mediated objects (`.bat`, `.cmd` in startup folders) are attributed by the target declared inside the script, with two equally weighted bases: the target script path appears in some process's command line, or the process's image path falls under the target directory declared in the script; matches are attributed to the object together with their child processes. A startup-folder launcher may forward to a script under a project directory; the actual `python -m app` process runs under that directory and holds the service's listening port. If the launcher itself has exited while the target interpreter is still running, the script path in the command line is the only available connection — the interpreter name is the same for any script and cannot serve as a basis. Attribution depends on command lines, parent-child relations, and image paths, all provided by the medium-tier process tree; the fast tier provides only process identity and resource numbers, so launcher attribution precision is capped at the medium-tier period.

When no rule matches an object, it returns an empty attribution and the sampling side writes a gap marker rather than zero; even if its process holds a listening port, the port is not used as attribution evidence — guessing objects backwards from ports would read a port held by an external process as the object running.

**The sampling gap is written on the state-model side, not in the collection layer.** An object with empty attribution writes one gap point per cycle, and an expired service state likewise writes a gap instead of reusing the previous value; `attribution.kind` in the snapshot explains why the object has no process, so a gap is not a silent "zero usage".

## 6. Key invariants

Each of the following corresponds to a class of failure that is hard to discover after the fact.

- **Bind only to the loopback address and require an access token generated at each installation.** Loopback alone blocks other hosts on the LAN; the token blocks arbitrary local processes and browser pages — any local program can reach `127.0.0.1`, and without a token a visited malicious page could drive the controller.
- **Managed service definitions can come only from loopback clients with the token, and saving a definition requires explicit confirmation.** The API accepts managed service definitions — absolute executable path, arguments, working directory, environment, run identity, supervision, and start-with-controller — because registering a service is the core operation of this product; forbidding writes would forbid the product itself. The relaxation applies only to the source of definitions and does not change constraints on the execution path: the submitted executable path must be absolute and must exist, the environment is passed as explicit values and never goes through shell PATH resolution; when a definition is created or updated, the fully resolved command line is presented to the user and explicitly confirmed before the definition is saved, never saved silently on a single submission. Starting or restarting a saved definition does not repeat this confirmation. The controller additionally injects a set of standard Windows environment variables — `SystemRoot`, `windir`, `SystemDrive`, `TEMP`, `TMP`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `ComSpec`, `PATHEXT`, `NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE` — and explicit values in the entry override same-named base values by variable name. These variables form the complete environment block of every managed child process: a Windows process started with an empty environment block fails during initialization, a Python service in that state exits with `WinError 10106` during Winsock initialization, and children also get no usable temp directory; requiring every registration to enumerate these variables would make the core operation unusable. Base environment and path lookup are two separate layers: the base environment only completes the child's environment block, while the executable and working directory are still resolved by absolute path and PATH lookup is still not used. The configuration file remains readable only by the current user. The token is delivered to the page through the tokenized URL and stored in `localStorage`, so any browser extension with script access to the page can read it; the defenses are loopback binding, the per-user read permission on the configuration file, and token validation on every API request, so no write succeeds without the token.
- **The residual risk accepted here must be stated.** Any local process that can read the token can register a service and thereby execute code as a restricted child process. This risk is accepted because the threat model is a single-user desktop: a process that can read that token could already run code directly. What the design refuses is upgrading it to arbitrary elevated execution — run identity can only take one of the four enumerated values and is explicitly declared by the definition: the standard-user tier takes the user's filtered token (source and rejected forms in Section 2), and the administrator tier uses the controller's high token only by per-entry choice. This difference is reflected in capability declarations; launch code does not infer it. The read permission of the configuration file is therefore part of the security boundary.
- **Template labels are derived from two configurations and are never written to disk.** Storing the label as a third field would make it inconsistent with the real identity and supervision after configuration changes, and the determination table would lose its single source of truth. All eight combinations are valid; the four unnamed ones show 自定义 (custom).
- **Child process identity is recorded as pid + start time + command-line fingerprint, not a bare pid.** Windows recycles pids; a pid recorded by the controller may point to a completely unrelated system process after the child exits. Start time distinguishes different processes with the same pid, and the command-line fingerprint distinguishes processes replaced externally, preventing a "stop" command from killing an innocent process — especially dangerous because the target process may be a system service.
- **Liveness of supervised objects is determined by the process identity held by the execution layer; detached objects are claimed by attribution rules; ports are only a health signal.** The execution layer creates supervised child processes itself, so pid + start time + command-line fingerprint is enough to determine precisely whether one is alive, and process exit is always detected; attribution and reclaiming of detached objects are in Section 3. Ports do not participate in liveness determination: the user cannot know in advance which port a service uses, requiring a declaration would make registration harder and would misjudge services that do not listen as failed. The cost of this choice is that when a process is alive but no longer serving, the port alone cannot distinguish it from a healthy process — this cost is accepted; the compensating signals for supervised objects are captured output and exit code, and detached objects have only process attribution and ports.
- **The controller reclaims its supervised child processes on exit, guaranteed by the Job Object.** Supervised child processes hold ports and handles; if they become orphans after the controller exits, the next start fails because the port is occupied, and the failure points to a parent process long gone. Supervised child processes are created suspended, assigned to a Job Object, and only after verifying `IsProcessInJob` is the thread resumed, with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` set: the child's first instruction is already inside the job, and Windows terminates all processes in the job when the handle closes, whether the controller exits normally, crashes, or is force-killed. The job must be created before the child; grandchildren inherit the job by default unless the child explicitly breaks away, so entries that themselves launch children are covered too. The cleanup routine in the exit handler only finishes up; it does not run on force-kill and cannot be the sole reclamation guarantee. **Detached child processes do not enter the job object**: controller exit does not terminate them, and the stop operation requires verification of attributed identity and startup-time fingerprint.
- **Command lines are stored exactly by absolute path.** A machine can have several Python installations, shims, and virtual environments on PATH, and the same command name resolves differently in different logon contexts; a launch method that depends on PATH resolution would start different interpreters at different times. Managed entries therefore store the full command and the resolved absolute executable path, and startup does not go through shell lookup.
- **UTF-8 across the whole chain, including standard streams to the PowerShell host.** On Chinese Windows the system ANSI code page is 936, and PowerShell's default encoding over non-terminal pipes relates to it; without explicitly fixing the encoding, paths, process titles, and startup entry names containing Chinese would be corrupted at the boundary. Both sides encode and decode as UTF-8 and reject results containing replacement characters.
- **A host restart does not affect the historical continuity of state.** A host restart loses its internal caches, but the state model's sample series and object revision numbers are held by the controller. After reconnecting, the controller replays cold-start queries and corrects observations, and history is not truncated. If series lived on the host side, one host crash would restart all trend charts from zero.
- **Sampling gaps are explicitly visible.** When a sampling cycle is stretched or lost entirely, a gap marker is written into the series and the trend chart breaks at that position. Filling zeros or linear interpolation would draw a collection pause caused by machine overload as "resource usage decreased", the most dangerous distortion in performance visualization. **A cycle without attribution also writes a gap**: when no process counts toward an object in a cycle, write a gap point rather than zero, and the snapshot's `attribution` field gives the reason. Recording "the object had no process this cycle" as zero usage would make disabled entries look exactly like processes being killed.

**Disabled and absent must be distinguishable.** In autostart sources, "the entry exists but is disabled" and "the entry has been deleted" are two different things in the interface and correspond to two different user actions. The controller uses the actual autostart source as the inventory and StartupApproved as the enabled-state attribute; when the enabled-state record is missing, it applies platform default semantics and explicitly marks the value as inferred.

**The controller's own update path is single.** The controller process and frontend static assets are produced by the same build and served from the same origin by the controller, so behavior and interface come from one artifact set. The server sends its build identifier as `build` in the SSE `hello` event.

## 7. Risks and trade-offs

**The elevation surface is the attack surface.** A controller resident with an administrator token and listening on local HTTP is packaging administrator capability as a network endpoint. The risk is not elevation itself but endpoint exposure. Mitigations are fixed in the key invariants (loopback binding, token, token readable only by the current user); the residual risk is carried by the set of constraints "definitions come from loopback clients, saving a definition requires explicit confirmation, run identity is explicitly declared within four tiers by the definition".

**The registration interface turns any process that can read the token into a code-execution surface.** Any local process that can read the token can register a service and make it run as a restricted child process. This risk is accepted deliberately; the reasons and boundaries are in Section 6; it also draws a line that must not be crossed: run identity can only take one of the four enumerated values and is explicitly declared by the definition, the standard-user tier must use the user's filtered token (source in Section 2), the administrator tier requires per-entry choice, and path validation of service definitions is not skipped because the source is trusted. Any change that relaxes these two points for convenience should be rejected.

**Boot timing cannot be assumed.** A logon trigger firing before the network is ready, before WSL distributions are mounted, or before the Docker daemon starts is normal. Managed objects' prerequisites are therefore explicitly declared and polled for readiness, not fixed delays; the controller itself stays running while dependencies are not ready and truthfully shows 等待依赖 (waiting for dependencies), not recording startup failure as a service fault. This is where existing autostart scripts are most likely to fail.

**Stale entries in StartupApproved.** The key retains the historical enabled/disabled state of uninstalled programs — about twenty entries accumulated in the reference environment. Building the inventory from StartupApproved would conjure a batch of nonexistent startup entries in the interface and make the user believe something is running secretly; the rule separating inventory from state is in Section 6. Cleaning stale entries is a slow-tier analysis result: advice only, never automatic deletion.

**Degradation after the scheduled task is unregistered.** The controller can still start (if launched from elsewhere), but all write operations requiring administrator rights fail and it no longer starts automatically at the next logon. The system must present this state as "unregistered / de-elevated" rather than failing silently; recovery needs one UAC re-registration. Unregistering the task is therefore an action requiring explicit confirmation.

**The same service launched twice.** A user startup folder may already contain launchers for services that are also registered as managed, backed by processes on their usual ports. If so, the controller's logon start competes with the startup folder's execution for the same port; one fails and the other becomes an uncontrolled instance. The correct way to take over is to disable the original autostart entry first, then register. Registration does not ask for a port, so this conflict is exposed by passive observation: the same port held by multiple objects, or its process attributed to another object, enters the anomaly view; if the instance that loses the port is a supervised object, its captured output and exit code give the reason.

**The detached tier gives up the job object's reclamation guarantee.** Detached processes keep holding ports, files, and memory after the controller exits, which is exactly why the tier exists; the cost is that these resources are not released with the controller, and leftover processes after a controller crash are outside the reclamation guarantee. The supervised tier does not bear this cost.

**Write operations on adopted items are modifying someone else's state.** Disabling an autostart entry changes the next logon's behavior; the user may re-enable it through another tool. The controller does not perform adversarial monitoring and only reflects differences truthfully within the sampling cycle.

**The chain from a high-integrity parent process to a restricted child has been verified in the reference environment.** An elevated controller creates a Medium child with a restricted token; the child runs normally and returns output. The child token's integrity SID is `S-1-16-8192`, and the controller's is `S-1-16-12288`. The premise of the chain is that the child inherits the creator's existing console: a restricted token can inherit a console but cannot create a new one, and specifying `CREATE_NO_WINDOW` for the child makes it exit during initialization with `0xC0000142` and no output. The child's creation flags therefore do not contain that value; the creator's own console is windowless, and the child inherits that property.

**Standard-user children land on the user's interactive desktop.** The interactive desktop is necessary for a GUI to work, and the controller launched by the scheduled task itself lives in the service window station. This tier therefore explicitly creates with `WinSta0\Default`; piped output, job assignment, and suspended creation have been proven equivalent to the other tiers on the interactive desktop, and the supervision form is unchanged. Pointing it at the controller's service window station would make GUI children stall or exit silently, which is why this tier must specify a desktop and is its only creation difference from the other three tiers.

## 8. Rejected approaches

- **Electron / Tauri desktop package**: introduces a second runtime, a packaging pipeline, and a larger resident memory for a local single-user console, and gains only "looks like a desktop application"; a browser tab already satisfies all interaction needs.
- **Pure HTML + JS frontend**: the core is continuously updated incremental state and canvas trend charts; scripts without a build step are hard to keep correct at scale as state management grows.
- **UI component frameworks and chart libraries**: component reuse bought with bundle size and style intrusion does not hold at this number of pages; a trend line only needs a polyline on canvas.
- **Per-process WMI performance data**: about 170 ms per read and requiring double-read balancing, an order of magnitude more expensive than `Get-Process`, with only finer counters as the benefit.
- **Browser whole-table polling**: pushing diff computation to the frontend means every page pulls the full table and compares it itself, consuming continuously even when idle; incremental push does the work once on the stateful side.
- **UI unable to submit command lines at all**: this blocks "a page driving the controller to execute arbitrary commands", at the cost of turning the product's core operation — registering a service to manage — into something that requires manually editing the configuration file, which is equally writable by any process that can read the token. The narrowed constraint retains explicit confirmation before a definition is saved and path validation, see Section 6.
- **Managing Windows service start types at this stage**: service start types are intertwined with dependency chains, shared hosts, and the startup order of other services, and failures are more serious than autostart entries; this stage is read-only. Scheduled tasks have an independent enabled state and can therefore be toggled.
- **Including containers and WSL at this stage**: the two runtimes have different lifecycles and process models; including them too early would force the unified abstraction to deform for them.
- **`runas /trustlevel:0x20000`**: named de-elevation, but measured to strip only privileges and the Administrators group, not the integrity level (a process at Medium or above stays at its level); it also buffers child output and depends on an interactive window station, so it cannot be used for supervised children.
- **`explorer.exe` delegated launch**: obtains Medium, but discards standard input/output redirection and the exit code; the child is attributed to explorer, and neither supervision nor reclamation is possible, so it is only suitable for one-shot release; it depends on an interactive shell and is not available in every context. Duplicating explorer's token to create the process yourself is not in this category; it is the correct path for the standard-user tier, see Section 2.
- **Taking the UAC linked token (`TokenLinkedToken`) as the standard-user tier**: in scheduled-task form the linked token is a SecurityIdentification-level impersonation token, and the kernel refuses to duplicate it into a primary token (1346), proven by matrix; see Section 2.
- **Copying from the High token and only lowering the integrity level to impersonate a standard user**: the Administrators group stays enabled in the token, it is not equivalent to the filtered token the user gets from double-clicking, and the elevation surface grows; the approximate construction that removes privileges according to LUAFILTER semantics is likewise rejected, with reasons and evidence in Section 2.
- **Pushing many commands at once for concurrency**: measured to execute serially inside the host, 81–410 ms each, slower than sequential round trips.

## 9. Development and verification environment

The following are facts verified in the reference development environment.

**Toolchain**: Windows 11, Node.js 24 or later, pnpm, and PowerShell 7 (Core). Measurements in this document were taken in that environment; absolute values depend on process count and cache state.

**.NET SDK: not installed in the reference development environment.** The `dotnet` executable is present but `dotnet --list-sdks` reports no SDKs; only the runtime is installed. Building .NET services therefore requires an additional installation.

**This conclusion has a clear effect on technology choice.** Assuming a single-process .NET service, it could indeed read processes and the registry directly through native handles with `System.Diagnostics` and `System.Management` without a persistent PowerShell host, saving a cross-process protocol and serialization layer. But it requires a new SDK and toolchain, and the full-enumeration cost bottleneck exists on the .NET side as well; the advantage of `netstat`/`Get-Process` comes from the query itself, not the language. With the SDK absent, the conclusion is to keep Node + persistent PowerShell host: the cost is a JSON-lines protocol over standard streams and encoding constraints on both sides; the benefit is no new build chain, a shared language with the frontend, and native adapters that can be replaced one by one.

**Directory layout**:

```
docs/                  Architecture and design documents
  ARCHITECTURE.md      This document
src/
  main/                Process entry, dependency assembly, lifecycle and reaping
  model/               Managed objects, observation snapshots, state model
  collect/             Sampling schedule and observation-source adapters
  execute/             Managed launch and supervision, adopted start/stop, port handling
  config/              Persistence and validation of definitions, projects, settings
  host/                Persistent PowerShell host client and native scripts
  api/                 Token validation, command interface, incremental push
web/                   React frontend source and configuration
public/                Built frontend assets, generated by pnpm build
```

Other documents reference this document's sections and the module directories above by relative path, for example `../src/collect/`, `../src/host/`. New modules are registered along the same dependency direction without restating their internal implementation here.
