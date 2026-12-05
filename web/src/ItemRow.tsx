import { useEffect, useState } from 'react';
import { updateManaged } from './api';
import { formatCpu, formatBytes } from './format';
import { useItem, useMetric } from './hooks';
import { ATTRIBUTION_HINTS, SHORT_SOURCE_LABELS, attributionNote, badgeFor, reasonText, rowTone, statusInputOf } from './labels';
import { Glyph, templateGlyph } from './icons';
import { Sparkline } from './Sparkline';
import type { ConsoleStore } from './store';
import { templateLabelFor } from './templates';
import { useApp } from './ui';
import type { ActionName, ManagedItemSnapshot } from './types';

export type InlineAction = ActionName | 'enable' | 'disable';

export interface RowCommands {
  readonly pending: readonly string[];
  readonly run: (item: ManagedItemSnapshot, action: InlineAction) => void;
  readonly processControl?: boolean;
}

function subLineOf(item: ManagedItemSnapshot): string {
  if (item.family === 'managed') {
    const ports = item.ports
      .map((port) => port.port)
      .filter((port, index, list) => list.indexOf(port) === index)
      .sort((left, right) => left - right);
    return ports.length > 0 ? ports.join(', ') : '无监听端口';
  }
  const parts: string[] = [SHORT_SOURCE_LABELS[item.source]];
  if (item.ports.length > 0) {
    const ports = item.ports
      .map((port) => port.port)
      .filter((port, index, list) => list.indexOf(port) === index)
      .sort((left, right) => left - right);
    parts.push(ports.join(', '));
  }
  return parts.join(' · ');
}

function ResourceCell({ store, itemId, hint }: { store: ConsoleStore; itemId: string; hint: string }): React.JSX.Element {
  const metric = useMetric(store, itemId);
  if (metric === undefined || metric.latest === null) {
    return (
      <div className="res">
        <span className="nodata" title={hint}>
          无数据
        </span>
      </div>
    );
  }
  const point = metric.latest;
  if (point.gap) {
    return (
      <div className="res">
        <span className="nodata" title={hint}>
          无数据
        </span>
      </div>
    );
  }
  return (
    <div className="res">
      <span className="res-cpu">{formatCpu(point.cpuPercent)}</span>
      <span className="res-mem">{formatBytes(point.memoryBytes)}</span>
    </div>
  );
}

function TrendCell({ store, itemId, hint }: { store: ConsoleStore; itemId: string; hint: string }): React.JSX.Element {
  const metric = useMetric(store, itemId);
  const empty = metric === undefined || metric.seriesState !== 'live';
  return (
    <div className={`spark-wrap ${empty ? 'spark-wrap-empty' : ''}`} title={empty ? hint : undefined}>
      <Sparkline store={store} itemId={itemId} />
      {empty ? <span className="spark-note">无数据</span> : null}
    </div>
  );
}

function StartWithControllerSwitch({ item, pending }: { readonly item: ManagedItemSnapshot; readonly pending: boolean }): React.JSX.Element {
  const { token, addReceipt } = useApp();
  const [busy, setBusy] = useState(false);
  const enabled = item.startWithController;
  const toggle = (): void => {
    if (token === null || busy || pending) {
      return;
    }
    const definitionId = item.id.startsWith('managed:') ? item.id.slice('managed:'.length) : item.id;
    const draft = {
      id: definitionId,
      label: item.definition.label,
      projectId: item.definition.projectId,
      executablePath: item.definition.executablePath ?? '',
      args: item.definition.args ?? [],
      workingDirectory: item.definition.sourceDetail,
      environment: item.definition.environment ?? {},
      startWithController: !enabled,
      identity: item.identity ?? 'restricted',
      supervision: item.supervision ?? 'supervised',
      disabled: item.capabilities.readOnly,
    };
    setBusy(true);
    void updateManaged(token, draft, true)
      .then((decision) => {
        addReceipt({
          receipt: null,
          itemId: item.id,
          label: item.definition.label,
          action: enabled ? '取消随控制器启动' : '随控制器启动',
          accepted: decision.status === 200,
          detail: decision.status === 200 ? (enabled ? '不再随控制器启动' : '将随控制器启动') : (decision.body?.errors ?? [decision.errorMessage ?? '更新失败']).join('；'),
          at: Date.now(),
        });
      })
      .finally(() => setBusy(false));
  };
  return (
    <button
      type="button"
      className={`switch ${enabled ? 'switch-on' : 'switch-off'}`}
      role="switch"
      aria-checked={enabled}
      aria-label={`${item.definition.label} 随控制器启动`}
      title={enabled ? '点击后不再随控制器启动' : '点击后随控制器启动'}
      disabled={busy || pending}
      onClick={toggle}
    >
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
    </button>
  );
}

function InlineControls({ item, commands }: { readonly item: ManagedItemSnapshot; readonly commands: RowCommands }): React.JSX.Element {
  const pending = commands.pending.includes(item.id);
  if (item.family === 'managed') {
    const phase = item.service?.phase ?? 'idle';
    const externalRunning = item.attribution.kind === 'external' && item.processes.length > 0;
    const running = phase === 'running' || externalRunning;
    const transitioning = pending || phase === 'starting' || phase === 'stopping';
    const startTitle = item.capabilities.start ? undefined : (item.capabilities.startHint ?? '控制器当前不能启动这个服务');
    const stopTitle = item.capabilities.stop ? undefined : '控制器当前不能停止这个服务';
    const restartTitle = item.capabilities.restart ? undefined : '控制器当前不能重启这个服务';
    return (
      <div className="row-actions">
        {transitioning ? (
          <button type="button" className="btn btn-sm btn-primary" disabled>
            {phase === 'starting' || (pending && !running) ? '启动中…' : '停止中…'}
          </button>
        ) : running ? (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!item.capabilities.stop}
              title={stopTitle}
              onClick={() => commands.run(item, 'stop')}
            >
              停止
            </button>
            {externalRunning ? null : (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={!item.capabilities.restart}
                title={restartTitle}
                onClick={() => commands.run(item, 'restart')}
              >
                重启
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!item.capabilities.start}
            title={startTitle}
            onClick={() => commands.run(item, 'start')}
          >
            启动
          </button>
        )}
      </div>
    );
  }
  return <AdoptedProcessButton item={item} commands={commands} />;
}

function AdoptedAutostartSwitch({ item, commands }: { readonly item: ManagedItemSnapshot; readonly commands: RowCommands }): React.JSX.Element {
  const pending = commands.pending.includes(item.id);
  const enabled = item.enabled !== false;
  if (item.capabilities.enable || item.capabilities.disable) {
    const next: InlineAction = item.enabled === false ? 'enable' : 'disable';
    const available = next === 'enable' ? item.capabilities.enable : item.capabilities.disable;
    return (
      <button
        type="button"
        className={`switch ${enabled ? 'switch-on' : 'switch-off'}`}
        role="switch"
        aria-checked={enabled}
        aria-label={`${item.definition.label} 自启状态`}
        title={next === 'enable' ? '点击启用' : '点击停用'}
        disabled={!available || pending}
        onClick={() => commands.run(item, next)}
      >
        <span className="switch-track" aria-hidden="true">
          <span className="switch-knob" />
        </span>
      </button>
    );
  }
  const unavailableTitle =
    item.source === 'auto-service'
      ? reasonText(item.observation.reason) ?? '这一版只读取服务状态，不修改它的启动方式'
      : item.source === 'logon-task'
        ? '切换计划任务需要已提权的控制器；当前令牌未提权，写操作会被拒绝'
        : '修改这一项需要已提权的控制器';
  return (
    <button
      type="button"
      className={`switch switch-unavailable ${enabled ? 'switch-on' : 'switch-off'}`}
      role="switch"
      aria-checked={enabled}
      aria-label={`${item.definition.label} 的启用开关不可用`}
      aria-disabled="true"
      title={unavailableTitle}
      disabled
    >
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
    </button>
  );
}

function AdoptedProcessButton({ item, commands }: { readonly item: ManagedItemSnapshot; readonly commands: RowCommands }): React.JSX.Element | null {
  if (commands.processControl !== true) {
    return null;
  }
  const pending = commands.pending.includes(item.id);
  const running = item.processes.length > 0 || item.observation.observed === 'running';
  if (running) {
    const disabled = !item.capabilities.stop;
    return (
      <button
        type="button"
        className="btn btn-sm btn-primary"
        disabled={disabled || pending}
        title={disabled ? (item.capabilities.stopHint ?? '控制器当前不能停止这个条目') : `停止 ${item.definition.label} 的进程`}
        onClick={() => commands.run(item, 'stop')}
      >
        停止
      </button>
    );
  }
  const disabled = !item.capabilities.start;
  return (
    <button
      type="button"
      className="btn btn-sm btn-primary"
      disabled={disabled || pending}
      title={disabled ? (item.capabilities.startHint ?? '控制器当前不能启动这个条目') : `启动 ${item.definition.label}`}
      onClick={() => commands.run(item, 'start')}
    >
      启动
    </button>
  );
}

export interface ItemRowProps {
  readonly store: ConsoleStore;
  readonly itemId: string;
  readonly commands: RowCommands;
}

export function ItemRow({ store, itemId, commands }: ItemRowProps): React.JSX.Element | null {
  const item = useItem(store, itemId);
  const metric = useMetric(store, itemId);
  const { openDetail } = useApp();
  if (item === undefined) {
    return null;
  }
  const snapshot = item.snapshot;
  const status = statusInputOf(snapshot);
  const point = metric?.latest ?? null;
  const cpuPercent = point !== null && !point.gap ? point.cpuPercent : null;
  const badge = badgeFor(status);
  const tone = rowTone(status, cpuPercent);
  const hint =
    snapshot.attribution.detail !== null && snapshot.attribution.detail.length > 0
      ? snapshot.attribution.detail
      : ATTRIBUTION_HINTS[snapshot.attribution.kind];
  const note = snapshot.enabled === false ? null : attributionNote(snapshot.attribution.kind);

  return (
    <div className={`row row-${tone}`} data-item-id={snapshot.id}>
      <div className="cell-name">
        <div className="name-line">
          <div className="name-main" title={snapshot.definition.command ?? snapshot.definition.label}>
            {snapshot.definition.label}
          </div>
        </div>
        <div className="name-sub" title={snapshot.definition.command ?? snapshot.definition.sourceDetail}>
          {snapshot.family === 'managed' ? (
            <>
              <span className="chip-sm muted template-tag" data-testid="template-tag">
                <Glyph name={templateGlyph(snapshot.templateKey)} />
                {templateLabelFor(snapshot.templateKey)}
              </span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span className="name-sub-text">{subLineOf(snapshot)}</span>
        </div>
      </div>
      <div className="cell-status">
        <span className={`badge badge-${badge.tone}`} title={badge.hint ?? undefined}>
          <span className="badge-dot" aria-hidden="true" />
          {badge.text}
        </span>
        {note !== null ? (
          <span className="attr-note" title={hint}>
            {note}
          </span>
        ) : null}
      </div>
      <div className="cell-resource">
        <ResourceCell store={store} itemId={snapshot.id} hint={hint} />
      </div>
      <div className="cell-trend">
        <TrendCell store={store} itemId={snapshot.id} hint={hint} />
      </div>
      <div className="cell-switch">
        {snapshot.family === 'managed' ? (
          <StartWithControllerSwitch item={snapshot} pending={commands.pending.includes(snapshot.id)} />
        ) : (
          <AdoptedAutostartSwitch item={snapshot} commands={commands} />
        )}
      </div>
      <div className="cell-actions">
        <InlineControls item={snapshot} commands={commands} />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => openDetail(snapshot.id)}>
          详情
        </button>
      </div>
    </div>
  );
}

export function useFlash(key: string): [boolean, () => void] {
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!flash) {
      return;
    }
    const timer = window.setTimeout(() => setFlash(false), 900);
    return () => window.clearTimeout(timer);
  }, [flash]);
  void key;
  return [flash, () => setFlash(true)];
}

