import { useCallback, useEffect, useRef, useState } from 'react';
import { stripAnsi } from './ansi';
import { fetchOutput, postItemProcess, postManagedAction } from './api';
import { formatBytes, formatClock, formatCpu, formatDateTime, formatProcessStart } from './format';
import { useItem, useMetric } from './hooks';
import { ATTRIBUTION_LABELS, PROVENANCE_LABELS, SOURCE_LABELS, badgeFor, reasonText, statusInputOf } from './labels';
import { Sparkline } from './Sparkline';
import type { ConsoleStore } from './store';
import { CloseButton, Glyph, identityGlyph, supervisionGlyph } from './icons';
import { IDENTITY_LABELS, SUPERVISION_LABELS } from './templates';
import { useApp } from './ui';
import type { ActionName, ManagedItemSnapshot, OutputLine } from './types';

const POLL_MS = 1200;
const MAX_LINES = 500;

interface OutputState {
  readonly lines: readonly OutputLine[];
  readonly cursor: number;
  readonly dropped: number;
  readonly capacity: number;
  readonly error: string | null;
}

const EMPTY_OUTPUT: OutputState = { lines: [], cursor: 0, dropped: 0, capacity: 0, error: null };

export function DetailDrawer({
  store,
  token,
  itemId,
  onClose,
}: {
  readonly store: ConsoleStore;
  readonly token: string | null;
  readonly itemId: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const item = useItem(store, itemId);
  const metric = useMetric(store, itemId);
  const { addReceipt, openWizard } = useApp();
  const [pending, setPending] = useState<ActionName | null>(null);
  const [externalConfirm, setExternalConfirm] = useState(false);
  const [output, setOutput] = useState<OutputState>(EMPTY_OUTPUT);
  const [follow, setFollow] = useState(true);
  const [subscribeOutput, setSubscribeOutput] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const snapshot: ManagedItemSnapshot | null = item?.snapshot ?? null;
  const isManaged = snapshot?.family === 'managed';
  const outputAvailable = snapshot?.outputAvailable === true;

  useEffect(() => {
    if (!isManaged || !outputAvailable || token === null || !subscribeOutput) {
      setOutput(EMPTY_OUTPUT);
      return;
    }
    let cancelled = false;
    let cursor = 0;
    let timer: number | null = null;

    const poll = async (): Promise<void> => {
      const page = await fetchOutput(token, itemId, cursor);
      if (cancelled) {
        return;
      }
      if (page === null) {
        setOutput((previous) => ({ ...previous, error: '输出不可用' }));
        timer = window.setTimeout(() => void poll(), POLL_MS);
        return;
      }
      cursor = page.cursor;
      setOutput((previous) => {
        const merged = page.lines.length === 0 ? [...previous.lines] : [...previous.lines, ...page.lines];
        const bounded = merged.length > MAX_LINES ? merged.slice(merged.length - MAX_LINES) : merged;
        return { lines: bounded, cursor: page.cursor, dropped: page.dropped, capacity: page.capacity, error: null };
      });
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [isManaged, outputAvailable, itemId, token, subscribeOutput]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element === null || !follow) {
      return;
    }
    element.scrollTop = element.scrollHeight;
  }, [output.lines, follow]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (element === null) {
      return;
    }
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    setFollow(atBottom);
  }, []);

  const runAction = async (action: ActionName): Promise<void> => {
    if (token === null || snapshot === null) {
      return;
    }
    setPending(action);
    try {
      const call = await postManagedAction(token, snapshot.id, action);
      const result = call.result;
      addReceipt({
        receipt: null,
        itemId: snapshot.id,
        label: snapshot.definition.label,
        action: result?.action ?? action,
        accepted: result?.accepted === true,
        detail: result?.detail ?? call.errorMessage ?? '没有收到结果',
        at: Date.now(),
      });
    } finally {
      setPending(null);
    }
  };

  const runExternalStop = async (): Promise<void> => {
    if (token === null || snapshot === null) {
      return;
    }
    setPending('stop');
    try {
      const decision = await postItemProcess(token, snapshot.id, 'stop', true);
      const result = decision.result;
      addReceipt({
        receipt: null,
        itemId: snapshot.id,
        label: snapshot.definition.label,
        action: '停止',
        accepted: result?.accepted === true,
        detail:
          result?.detail ??
          (decision.errorMessage ?? (decision.errors.length > 0 ? decision.errors.join('；') : `HTTP ${decision.status}`)),
        at: Date.now(),
      });
    } finally {
      setPending(null);
      setExternalConfirm(false);
    }
  };

  if (snapshot === null) {
    return (
      <aside className="drawer" role="dialog" aria-label="条目详情">
        <div className="drawer-head">
          <span>条目已移除</span>
          <CloseButton label="关闭详情" onClick={onClose} />
        </div>
      </aside>
    );
  }

  const status = statusInputOf(snapshot);
  const badge = badgeFor(status);
  const point = metric?.latest ?? null;
  const ports = [...new Set(snapshot.ports.map((port) => port.port))].sort((left, right) => left - right);
  const consoleLines = output.lines;
  const environment = snapshot.definition.environment ?? {};
  const args = snapshot.definition.args ?? [];

  return (
    <aside className="drawer" role="dialog" aria-label={`${snapshot.definition.label} 详情`} data-item-id={snapshot.id}>
      <header className="drawer-head">
        <div className="drawer-title">
          <h2>{snapshot.definition.label}</h2>
          <span className={`badge badge-${badge.tone}`} title={badge.hint ?? undefined}>
            <span className="badge-dot" aria-hidden="true" />
            {badge.text}
          </span>
        </div>
        <CloseButton label="关闭详情" onClick={onClose} />
      </header>
      <div className="drawer-body">
        <section className="dsec">
          <h3>定义</h3>
          <dl className="facts">
            <dt>完整命令行</dt>
            <dd className="mono wrap">{snapshot.definition.command ?? '（不可读）'}</dd>
            <dt>可执行文件</dt>
            <dd className="mono wrap">
              {snapshot.definition.executablePath ?? '（未能解析）'}
              {!snapshot.definition.executableResolved ? (
                <span className="warn-inline">该路径当前无法解析为已存在的文件，启动前会被拒绝</span>
              ) : null}
            </dd>
            <dt>工作目录</dt>
            <dd className="mono wrap">{snapshot.definition.sourceDetail}</dd>
            <dt>来源</dt>
            <dd>
              {SOURCE_LABELS[snapshot.source]} · {PROVENANCE_LABELS[snapshot.provenance]}
            </dd>
            {snapshot.autostartTarget !== null ? (
              <>
                <dt>写入目标</dt>
                <dd className="mono wrap">
                  {snapshot.autostartTarget.keyKind === 'ScheduledTask'
                    ? `计划任务 ${snapshot.autostartTarget.taskPath ?? ''}${snapshot.autostartTarget.entryName}`
                    : `${snapshot.autostartTarget.scope === 'machine' ? 'HKLM' : 'HKCU'} StartupApproved\\${snapshot.autostartTarget.keyKind} · ${snapshot.autostartTarget.entryName}`}
                </dd>
              </>
            ) : null}
            {snapshot.family === 'managed' ? (
              <>
                <dt>参数</dt>
                <dd className="mono wrap">{args.length === 0 ? '（无参数）' : args.join(' ')}</dd>
                <dt>环境变量</dt>
                <dd className="mono wrap">
                  {Object.keys(environment).length === 0
                    ? '（无显式覆盖，使用控制器注入的基础环境）'
                    : Object.entries(environment)
                        .map(([name, value]) => `${name}=${value}`)
                        .join('\n')}
                </dd>
                <dt>运行身份 · 监管</dt>
                <dd data-testid="detail-identity-supervision">
                  {identitySupervisionFacts(snapshot)}
                  {snapshot.supervision === 'detached' ? (
                    <span className="muted small">（独立监管，不接管输出）</span>
                  ) : null}
                </dd>
                <dt>退出码</dt>
                <dd className="mono">{snapshot.service?.exit?.code ?? '—'}</dd>
              </>
            ) : null}
          </dl>
        </section>

        <section className="dsec">
          <h3>观测</h3>
          <dl className="facts">
            <dt>归属</dt>
            <dd>
              {ATTRIBUTION_LABELS[snapshot.attribution.kind]}
              {snapshot.attribution.detail !== null ? <span className="muted"> · {snapshot.attribution.detail}</span> : null}
            </dd>
            <dt>当前资源</dt>
            <dd className="mono">
              CPU {formatCpu(point !== null && !point.gap ? point.cpuPercent : null)} · 内存{' '}
              {formatBytes(point !== null && !point.gap ? point.memoryBytes : null)}
              {point?.gap === true ? <span className="warn-inline">本周期未采到数据</span> : null}
            </dd>
            <dt>趋势</dt>
            <dd className="drawer-spark">
              <Sparkline store={store} itemId={snapshot.id} />
            </dd>
            <dt>归属进程</dt>
            <dd>
              {snapshot.processes.length === 0 ? (
                <span className="muted">没有归入该条目的进程</span>
              ) : (
                <ul className="proclist">
                  {snapshot.processes.map((process) => (
                    <li key={`${process.pid}-${process.commandFingerprint}`}>
                      <span className="mono">{process.name}</span>
                      <span className="muted">pid {process.pid}</span>
                      <span className="muted">启动于 {formatProcessStart(process.startedAtTicks)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {snapshot.observation.reason !== null ? (
                <div className="muted small">{reasonText(snapshot.observation.reason)}</div>
              ) : null}
            </dd>
            <dt>监听端口（观测值）</dt>
            <dd>
              {ports.length === 0 ? (
                <span className="muted">本周期没有观测到该条目进程持有监听端口</span>
              ) : (
                <span className="chips">
                  {ports.map((port) => (
                    <span className="chip-sm" key={port}>
                      {port}
                    </span>
                  ))}
                </span>
              )}
              <div className="muted small">端口由进程归属被动推导，不是配置项；没有端口不代表对象异常。</div>
            </dd>
            <dt>最后观测</dt>
            <dd className="mono">{formatDateTime(snapshot.observation.lastObservedAt)}</dd>
          </dl>
        </section>

        {snapshot.family === 'managed' ? (
          <section className="dsec">
            <h3>控制</h3>
            <div className="drawer-actions">
              {(() => {
                const phase = snapshot.service?.phase ?? 'idle';
                const externalRunning = snapshot.attribution.kind === 'external' && snapshot.processes.length > 0;
                const running = phase === 'running' || externalRunning;
                if (pending !== null || phase === 'starting' || phase === 'stopping') {
                  const label = pending === 'restart' ? '重启中…' : pending === 'stop' || phase === 'stopping' ? '停止中…' : '启动中…';
                  return (
                    <button type="button" className="btn btn-primary" disabled>
                      {label}
                    </button>
                  );
                }
                if (running) {
                  return (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!snapshot.capabilities.stop}
                        title={snapshot.capabilities.stop ? undefined : '控制器当前不能停止这个服务'}
                        onClick={() => {
                          if (externalRunning) {
                            setExternalConfirm(true);
                          } else {
                            void runAction('stop');
                          }
                        }}
                      >
                        停止
                      </button>
                      {externalRunning ? null : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={!snapshot.capabilities.restart}
                          title={snapshot.capabilities.restart ? undefined : '控制器当前不能重启这个服务'}
                          onClick={() => void runAction('restart')}
                        >
                          重启
                        </button>
                      )}
                    </>
                  );
                }
                return (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!snapshot.capabilities.start}
                    title={snapshot.capabilities.start ? undefined : (snapshot.capabilities.startHint ?? '控制器当前不能启动这个服务')}
                    onClick={() => void runAction('start')}
                  >
                    启动
                  </button>
                );
              })()}
              <button type="button" className="btn" onClick={() => openWizard('edit', snapshot.id)}>
                编辑
              </button>
              <button type="button" className="btn btn-danger" onClick={() => openWizard('delete', snapshot.id)}>
                删除
              </button>
            </div>
            {externalConfirm ? (
              <div className="confirm-box">
                <p>
                  这一项由外部启动，不受控制器监督。将终止它当前归属的进程：
                  {snapshot.processes.length === 0
                    ? '（没有进程）'
                    : snapshot.processes.map((process) => `pid ${process.pid}`).join('、')}
                  。停止后需要用启动按钮重新拉起受监督的实例。
                </p>
                <div className="confirm-actions">
                  <button type="button" className="btn btn-danger" disabled={pending !== null} onClick={() => void runExternalStop()}>
                    确认停止
                  </button>
                  <button type="button" className="btn" onClick={() => setExternalConfirm(false)}>
                    取消
                  </button>
                </div>
              </div>
            ) : null}
            {snapshot.service?.reason !== null && snapshot.service?.reason !== undefined ? (
              <p className="warn-line">{reasonText(snapshot.service.reason)}</p>
            ) : null}
          </section>
        ) : null}

        {isManaged && outputAvailable ? (
          <section className="dsec">
            <div className="dsec-head">
              <h3>实时输出</h3>
              <label className="follow">
                <input type="checkbox" checked={subscribeOutput} onChange={(event) => setSubscribeOutput(event.target.checked)} />
                订阅
              </label>
              <label className="follow">
                <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
                跟随尾部
              </label>
              <span className="muted small">
                游标 {output.cursor} · 丢弃 {output.dropped} / 容量 {output.capacity}
              </span>
            </div>
            <div className="console" ref={scrollRef} onScroll={onScroll} role="log" aria-live="off">
              {consoleLines.length === 0 ? (
                <div className="console-empty">还没有捕获到输出</div>
              ) : (
                consoleLines.map((line, index) => (
                  <div key={`${line.seq}-${index}`} className={`console-line console-${line.stream}`}>
                    <span className="console-time">{formatClock(line.at)}</span>
                    <span className="console-text">{stripAnsi(line.text)}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        ) : null}
      </div>
    </aside>
  );
}

function identitySupervisionFacts(snapshot: ManagedItemSnapshot): React.JSX.Element {
  const identity = snapshot.identity;
  const supervision = snapshot.supervision;
  return (
    <>
      <span className="icon-text">
        {identity === null ? null : <Glyph name={identityGlyph(identity)} />}
        {identity === null ? '—' : IDENTITY_LABELS[identity]}
      </span>
      <span className="sep" aria-hidden="true">
        ·
      </span>
      <span className="icon-text">
        {supervision === null ? null : <Glyph name={supervisionGlyph(supervision)} />}
        {supervision === null ? '—' : SUPERVISION_LABELS[supervision]}
      </span>
      <span className="sep" aria-hidden="true">
        ·
      </span>
      {snapshot.startWithController ? '随控制器启动' : '不随控制器启动'}
    </>
  );
}
