# Interface guide

This document is for users. It explains what each page displays and the rules the interface does not repeat.

## 主机概览 (Host overview)

Summarizes the resource usage, sampling health, and boot-task status of the objects of interest. The top cards, in order, are total CPU of the objects of interest, total memory, number of running objects, number of gaps, and number of anomalous entries; below them are facts about sampling and the boot task, and the top eight resource ranking sorted by CPU.

- Total CPU is the sum of CPU across attributed processes; total memory is the sum of working sets across attributed processes. Resources shared with other services cannot be split per object and are therefore not counted twice.
- The curves inside the CPU and memory cards show the total trend over the last few minutes; gaps appear as breaks in the curve. Hovering over the CPU card shows the number of objects included in the total.
- 运行中 (Running) counts only entries with at least one process attributed to the object in the current cycle; entries without attribution evidence count as gaps.
- 缺口 / 无数据 (Gap / no data) counts entries with no attribution or interrupted collection, not as zero usage.

## 端口查询 (Port lookup)

Filters port observations from the latest snapshot by port, process, address, or owning object, and lists protocol, listening address, process name, and PID.

- Ports come from medium-tier sampling and lag process state by one sampling cycle; the table header shows the sampling time of that pass.
- Ports are observed results, not configuration. Managed objects do not register ports, and the absence of a listening port does not mean an object is abnormal.
- 未归属 (Unattributed) means the process behind the port is not attributed to any managed object; this is usually a system service or another program and is normal.

## 异常汇总 (Anomaly summary)

A checklist of five fixed checks, listing name, conclusion, and a one-sentence explanation. It remains visible when everything passes, confirming that monitoring is working. Checks that need attention expand the specific objects and link directly to their details.

- There are three conclusions: 正常 (clear), 需要注意 (needs attention), and 数据不可读 (data unreadable). 数据不可读 means a collection gap prevented a conclusion in this round; it differs from "no problem" and should be reviewed after collection recovers.
- The summary contains only the classes of problems that affect services and does not duplicate the full list; every conclusion is derived from observations already collected and adds no extra sampling.

## 托管启动 (Managed startup)

The list of services the controller launches as child processes from definitions. It provides start, stop, restart, group operations, create, and edit. Each row shows status, resources, trend, and actions, with a muted tag after the name: 后台服务 (backend service), GUI 应用 (GUI application), 管理员服务 (administrator service), 低权限沙箱 (low-integrity sandbox), or 自定义 (custom).

- The create and edit panel starts with a template choice: 后台服务 (backend service), GUI 应用 (GUI application), 管理员服务 (administrator service), and 低权限沙箱 (low-integrity sandbox); when the configuration matches no template it shows 自定义 (custom). Templates only fill in shortcuts; changing the configuration below updates the tag, and returning to a matching combination restores the template name. Choosing the GUI 应用 (GUI application) template also turns on 随控制器启动 (start with controller) by default; the other three templates leave the user's choice untouched.
- 详细配置 (Detailed configuration) at the bottom of the panel is collapsed by default; expanding it sets the run identity (管理员 / 普通用户 / 受限 / 低权限 — administrator / standard user / restricted / low integrity) and supervision (受监督 / 独立 — supervised / detached). 随控制器启动 (Start with controller) is independent of both and can be enabled in any combination.
- Supervised objects stop when the controller exits and have captured output; detached objects belong to the user, are unaffected by controller exit, and have no captured output. Closing the window is normal behavior, and detached objects never produce a "should be running but stopped" anomaly.
- The detail drawer shows the complete interpretation of the object: identity, supervision, and autostart; detached items note that output is not captured.
- The meaning of each run identity and the linked-token rationale are not explained in the interface; the interface only shows the current selection and the derived tag.
- Group operations return results per item; partial failure is a normal result, and failed items list their reasons separately.

## 系统启动 (System startup)

Mirrors Windows autostart sources: registry Run / RunOnce, the startup folders, logon-triggered scheduled tasks, and auto-start services, showing presence and enabled state.

- Windows service start types are read-only at this stage. The service dependency chain, shared-process relationships with other services, and startup order are intertwined; changing the start type is a system-level reconfiguration and is left to system tools.
- Scheduled tasks, Run entries, and startup-folder entries can toggle enabled state when permissions allow. The toggle changes only the enabled bit, not triggers, actions, or run identity.
- The enable switch shows the current state by slider position: right is enabled, left is disabled. The switch on read-only entries is not operable, but its position still reflects the true state.
- Original entries stay in place; the controller only reads and writes back the enabled state, neither moves nor copies them, so adoption is reversible.

## 计划任务 (Scheduled tasks)

A list of logon- and boot-triggered scheduled tasks whose enabled state can be toggled per entry.

- Scheduled tasks have an enabled state independent of their triggers, so they can be toggled separately; the controller does not modify triggers, actions, or run identity. Toggling requires an elevated controller; without elevation the switch is unavailable.
- Tasks are grouped by trigger: 登录 / 开机触发 (logon/boot-triggered) and 其他计划任务 (other scheduled tasks). Microsoft-authored tasks require explicit confirmation before toggling.

## 列表排序 (List sorting)

托管启动 (Managed startup), 系统启动 (System startup), and 计划任务 (Scheduled tasks) share one sort control in their toolbar: the field is 名称 (name), 资源 (resource), or 启用状态 (enabled state), and the adjacent button switches the direction. The default is name ascending; under this default, sampling updates do not change row order.

- Resource sorting compares rounded CPU; entries without data count as the lowest, and equal values compare memory, then name.
- Enabled-state sorting keeps entries with unknown state last in either direction.
- The preference is stored in browser localStorage under the key `sc.sort` and shared by the three pages.

## 设置 (Settings)

Read-only display of the controller's current runtime parameters: access method, token status, capability scope, boot task, child-process reaping, and last snapshot time. Persistent settings are maintained by the backend configuration file.

- The token is stored in browser localStorage under the key `sc.token`, where it persists across browser sessions until cleared, and in the local configuration file, which is readable only by the current user. To reopen the page in another browser or profile, use the tokenized link printed when the controller starts.

## 操作回执 (Operation receipts)

The results of start, stop, restart, edit, delete, and enable-toggle operations appear as floating bubbles in the lower-right corner of the window until manually closed.

- A green bubble means the operation was accepted; a red bubble means it was rejected or failed. The bubble keeps the object, action, result explanation, and time.
- New bubbles appear at the bottom of the stack and push older bubbles upward; while the detail drawer is open, bubbles still display on top.

## 行内状态 (Inline status)

- Each row shows only one status: 运行中 (running), 未运行 (not running), 状态未知 (unknown), etc.
- 未确认对应进程 (corresponding process not confirmed) means the status comes from indirect evidence (port occupancy or command line) without process-level confirmation; the detail drawer gives the specific basis.
- 未找到对应进程 (corresponding process not found) means no process could be attributed in this round; 未运行 (not running) is the observed state. The two have different meanings and can appear together.
