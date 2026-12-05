import { useMemo, useState } from 'react';
import { formatBytes, formatClock, formatCpu, formatDateTime, formatRelative } from '../format';
import { HostChartModal } from '../HostChartModal';
import { HostSparkline, type HostMetric } from '../HostSparkline';
import { useAnomalies, useChecks, useHealth, useHost, useIds, useSummary } from '../hooks';
import type { ConsoleStore } from '../store';
import { useApp } from '../ui';
import { useNow } from '../useNow';
import type { AnomalyCheck, AnomalyEntry, AnomalyKind } from '../types';

const NON_NOTABLE_PROVENANCE = 'microsoft';

export function HostPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const ids = useIds(store);
  const summary = useSummary(store);
  const host = useHost(store);
  const health = useHealth(store);
  const anomalies = useAnomalies(store);
  const now = useNow();
  const { go } = useApp();
  const [expanded, setExpanded] = useState<HostMetric | null>(null);

  const notable = useMemo(
    () => ids.filter((id) => store.getItem(id)?.snapshot.provenance !== NON_NOTABLE_PROVENANCE),
    [ids, store],
  );

  const top = useMemo(() => {
    const scored = notable.map((id) => {
      const view = store.getItem(id);
      const point = view?.latest ?? null;
      const cpu = point !== null && !point.gap ? (point.cpuPercent ?? 0) : 0;
      const memory = point !== null && !point.gap ? (point.memoryBytes ?? 0) : 0;
      return { id, cpu, memory, label: view?.snapshot.definition.label ?? id, gap: point === null || point.gap };
    });
    return scored.sort((left, right) => right.cpu - left.cpu).slice(0, 8);
  }, [notable, store]);

  const gap = health?.gaps;
  const gapText =
    gap === undefined
      ? null
      : [gap.fast ? '快档' : null, gap.medium ? '中档' : null, gap.slow ? '慢档' : null].filter((entry) => entry !== null);

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>主机概览</h1>
        </div>
      </header>

      <div className="cards">
        <article className="card" title={`${summary.itemCount} 个第三方来源对象`}>
          <div className="card-label">关注项合计 CPU</div>
          <div className="card-value">{formatCpu(host.cpuPercent)}</div>
          <button type="button" className="card-chart" aria-label="放大大盘 CPU 趋势" onClick={() => setExpanded('cpuPercent')}>
            <HostSparkline store={store} metric="cpuPercent" />
          </button>
        </article>
        <article className="card">
          <div className="card-label">关注项合计内存</div>
          <div className="card-value">{formatBytes(host.memoryBytes)}</div>
          <button type="button" className="card-chart" aria-label="放大大盘内存趋势" onClick={() => setExpanded('memoryBytes')}>
            <HostSparkline store={store} metric="memoryBytes" />
          </button>
        </article>
        <article className="card">
          <div className="card-label">运行中</div>
          <div className="card-value">
            {summary.runningCount}
            <span className="card-denom">/ {summary.itemCount}</span>
          </div>
          <div className="card-meter" aria-hidden="true">
            <span
              className="card-meter-fill card-meter-accent"
              style={{ width: `${summary.itemCount > 0 ? (summary.runningCount / summary.itemCount) * 100 : 0}%` }}
            />
          </div>
        </article>
        <article className={`card ${summary.gapCount > 0 ? 'card-warn' : ''}`}>
          <div className="card-label">缺口 / 无数据</div>
          <div className="card-value">
            {summary.gapCount}
            <span className="card-denom">/ {summary.itemCount}</span>
          </div>
          <div className="card-meter" aria-hidden="true">
            <span
              className="card-meter-fill card-meter-muted"
              style={{ width: `${summary.itemCount > 0 ? (summary.gapCount / summary.itemCount) * 100 : 0}%` }}
            />
          </div>
        </article>
        <article className={`card ${health !== null && health.status !== 'ok' ? 'card-warn' : ''}`}>
          <div className="card-label">异常条目</div>
          <div className={`card-value ${anomalies.length === 0 ? 'card-value-ok' : ''}`}>
            {anomalies.length}
            {anomalies.length === 0 ? (
              <span className="card-ok" aria-label="无异常">
                ✓
              </span>
            ) : null}
          </div>
          <div className="card-hint card-foot">
            <button type="button" className="link-btn" onClick={() => go('/status/anomalies')}>
              查看异常汇总
            </button>
          </div>
        </article>
      </div>

      <div className="split">
        <section className="panel">
          <header className="panel-head">
            <h2>采样健康</h2>
            <span className={`badge badge-${health?.status === 'ok' ? 'ok' : health?.status === 'degraded' ? 'warn' : 'err'}`}>
              <span className="badge-dot" aria-hidden="true" />
              {health === null ? '未知' : health.status === 'ok' ? '正常' : health.status === 'degraded' ? '降级' : '失败'}
            </span>
          </header>
          <dl className="facts facts-compact">
            <dt>最近快档</dt>
            <dd className="mono">
              {formatClock(health?.lastFastSampleAt ?? null)}（{formatRelative(health?.lastFastSampleAt ?? null, now)}）
            </dd>
            <dt>最近中档</dt>
            <dd className="mono">
              {formatClock(health?.lastMediumSampleAt ?? null)}（{formatRelative(health?.lastMediumSampleAt ?? null, now)}）
            </dd>
            <dt>最近慢档</dt>
            <dd className="mono">
              {formatClock(health?.lastSlowSampleAt ?? null)}（{formatRelative(health?.lastSlowSampleAt ?? null, now)}）
            </dd>
            <dt>采样轮次</dt>
            <dd className="mono">{health?.samplingCycles ?? '—'}</dd>
            <dt>主机状态</dt>
            <dd>
              {health?.hostStatus ?? '—'}
              {health?.hostPid !== null && health?.hostPid !== undefined ? ` · pid ${health.hostPid}` : ''}
            </dd>
            <dt>主机重启</dt>
            <dd className="mono">{health?.hostRestarts ?? '—'} 次</dd>
            <dt>采集缺口</dt>
            <dd>
              {gapText === null ? <span className="muted">无</span> : gapText.length === 0 ? <span className="muted">无</span> : <span className="warn-inline">{gapText.join(' / ')}采集中断</span>}
            </dd>
            <dt>最近错误</dt>
            <dd className="mono">{health?.lastError ?? '（无）'}</dd>
          </dl>
        </section>

        <section className="panel">
          <header className="panel-head">
            <h2>开机任务</h2>
            <span className={`badge badge-${health?.boot.status === 'registered-and-elevated' ? 'ok' : health?.boot.anomalous ? 'err' : 'warn'}`}>
              <span className="badge-dot" aria-hidden="true" />
              {health?.boot.status === 'registered-and-elevated' ? '已注册并提权' : health?.boot.status === 'not-registered' ? '未注册' : health?.boot.anomalous ? '异常' : '已知但未提权'}
            </span>
          </header>
          <dl className="facts facts-compact">
            <dt>任务全名</dt>
            <dd className="mono wrap">{health?.boot.taskFullName ?? '—'}</dd>
            <dt>触发器</dt>
            <dd>{health?.boot.logonTrigger === true ? '登录触发' : '缺失'}</dd>
            <dt>RunLevel</dt>
            <dd className="mono">{health?.boot.runLevel ?? '—'}</dd>
            <dt>完整性级别</dt>
            <dd className="mono">{health?.boot.integrityLevel ?? '—'}</dd>
            <dt>复检时间</dt>
            <dd className="mono">{formatDateTime(health?.boot.checkedAt ?? null)}</dd>
            <dt>说明</dt>
            <dd>{health?.boot.detail ?? '—'}</dd>
            <dt>处置</dt>
            <dd>{health?.boot.remedy ?? '—'}</dd>
            <dt>令牌</dt>
            <dd>
              {health?.capabilities.elevated === true ? '已提权' : '未提权'} · 用户 {health?.capabilities.user ?? '未知'}
            </dd>
          </dl>
        </section>
      </div>

      <section className="panel">
        <header className="panel-head">
          <h2>资源排行</h2>
          <span className="muted small">按最近周期的 CPU 排序，取前 8 项</span>
        </header>
        <div className="rank">
          {top.length === 0 ? (
            <p className="muted">还没有样本。</p>
          ) : (
            top.map((entry) => (
              <div className="rank-row" key={entry.id} data-item-id={entry.id}>
                <span className="rank-label">{entry.label}</span>
                <span className="rank-bar">
                  <span className="rank-fill" style={{ width: `${Math.min(100, entry.cpu)}%` }} />
                </span>
                <span className="rank-value">{formatCpu(entry.cpu)}</span>
                <span className="rank-mem">{entry.gap ? '缺口' : formatBytes(entry.memory)}</span>
              </div>
            ))
          )}
        </div>
      </section>

      {expanded === null ? null : (
        <HostChartModal store={store} metric={expanded} onClose={() => setExpanded(null)} />
      )}
    </section>
  );
}

const RESULT_TEXT: Readonly<Record<AnomalyCheck['result'], string>> = {
  clear: '正常',
  firing: '需要注意',
  unknown: '数据不可读，本项结论不可靠',
};

const RESULT_MARK: Readonly<Record<AnomalyCheck['result'], string>> = {
  clear: '○',
  firing: '●',
  unknown: '◐',
};

function entryIdFor(entry: AnomalyEntry): string | null {
  if (entry.kind === 'collection-degraded') {
    return null;
  }
  return entry.id;
}

function AnomalyRow({
  check,
  entries,
  onOpen,
}: {
  readonly check: AnomalyCheck;
  readonly entries: readonly AnomalyEntry[];
  readonly onOpen: (itemId: string) => void;
}): React.JSX.Element {
  return (
    <li className={`check-row check-row-${check.result}`} data-check-kind={check.kind}>
      <div className="check-head">
        <span className="check-mark" aria-hidden="true">
          {RESULT_MARK[check.result]}
        </span>
        <span className="check-label">{check.label}</span>
        <span className="check-result">{RESULT_TEXT[check.result]}</span>
      </div>
      <p className="check-desc">{check.description}</p>
      {check.result === 'firing' ? (
        <ul className="check-entries">
          {entries.map((entry) => {
            const itemId = entryIdFor(entry);
            return (
              <li className="check-entry" key={`${entry.id}-${entry.kind}`}>
                <span className="check-entry-label">{entry.label}</span>
                <span className="check-entry-detail">{entry.detail}</span>
                {itemId === null ? null : (
                  <button type="button" className="link-btn" onClick={() => onOpen(itemId)}>
                    查看详情
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

export function AnomaliesPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const checks = useChecks(store);
  const anomalies = useAnomalies(store);
  const { openDetail } = useApp();

  const firing = checks.filter((check) => check.result === 'firing');
  const unknown = checks.filter((check) => check.result === 'unknown');
  const byKind = useMemo(() => {
    const groups = new Map<AnomalyKind, AnomalyEntry[]>();
    for (const entry of anomalies) {
      const bucket = groups.get(entry.kind);
      if (bucket === undefined) {
        groups.set(entry.kind, [entry]);
      } else {
        bucket.push(entry);
      }
    }
    return groups;
  }, [anomalies]);

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>异常汇总</h1>
        </div>
        <div className="page-tools">
          <span className="muted small">
            共 {firing.length} 项需要处理 · 最后检查 {formatClock(store.getAnomaliesAt())}
          </span>
        </div>
      </header>

      <section className="panel">
        <ul className="check-list">
          {checks.map((check) => (
            <AnomalyRow
              key={check.kind}
              check={check}
              entries={byKind.get(check.kind) ?? []}
              onOpen={openDetail}
            />
          ))}
        </ul>
      </section>

      {unknown.length > 0 ? (
        <div className="notice">
          有 {unknown.length} 项因采集缺口无法得出结论，标记为「数据不可读」。这不是「没有问题」，恢复采集后再看。
        </div>
      ) : null}
    </section>
  );
}
