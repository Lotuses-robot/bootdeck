import { useMemo, useState } from 'react';
import { GroupedList, type GroupSpec } from '../GroupedList';
import type { RowCommands } from '../ItemRow';
import { postItemProcess, postManagedAction } from '../api';
import { useIds } from '../hooks';
import { CloseButton } from '../icons';
import { SortControl, useSortPreference } from '../sort';
import type { ConsoleStore } from '../store';
import { useApp } from '../ui';
import type { ActionName, ManagedItemSnapshot, ManagementResult } from '../types';

const managedGroup: readonly GroupSpec[] = [
  { key: 'managed', title: '托管服务', note: '由控制器监督的独立子进程' },
];

export function ManagedPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const ids = useIds(store);
  const { token, openWizard, addReceipt } = useApp();
  const [query, setQuery] = useState('');
  const [sortPreference, setSortPreference] = useSortPreference();
  const [pending, setPending] = useState<readonly string[]>([]);
  const [stopping, setStopping] = useState<ManagedItemSnapshot | null>(null);
  const [log, setLog] = useState<{ action: ActionName; results: readonly ManagementResult[]; error: string | null } | null>(
    null,
  );

  const managed = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return ids.filter((id) => {
      const snapshot = store.getItem(id)?.snapshot;
      if (snapshot === undefined || snapshot.family !== 'managed') {
        return false;
      }
      return needle.length === 0 || snapshot.definition.label.toLowerCase().includes(needle);
    });
  }, [ids, store, query]);

  const receipt = (itemId: string, label: string, action: string, accepted: boolean, detail: string): void => {
    addReceipt({
      receipt: null,
      itemId,
      label,
      action,
      accepted,
      detail,
      at: Date.now(),
    });
  };

  const stopExternal = (item: ManagedItemSnapshot): void => {
    if (token === null) {
      return;
    }
    setPending((current) => [...current, item.id]);
    void postItemProcess(token, item.id, 'stop', true)
      .then((decision) => {
        const result = decision.result;
        receipt(
          item.id,
          item.definition.label,
          '停止',
          result?.accepted === true,
          result?.detail ??
            (decision.confirmationRequired
              ? '需要确认后才能停止'
              : (decision.errorMessage ?? (decision.errors.length > 0 ? decision.errors.join('；') : `HTTP ${decision.status}`))),
        );
      })
      .finally(() => {
        setPending((current) => current.filter((id) => id !== item.id));
      });
  };

  const runOne = (item: ManagedItemSnapshot, action: ActionName): void => {
    if (token === null) {
      return;
    }
    if (action === 'stop' && item.attribution.kind === 'external') {
      setStopping(item);
      return;
    }
    setPending((current) => [...current, item.id]);
    void postManagedAction(token, item.id, action)
      .then((call) => {
        receipt(
          item.id,
          item.definition.label,
          actionLabel(action),
          call.result?.accepted === true,
          call.result?.detail ?? call.errorMessage ?? '没有收到结果',
        );
      })
      .finally(() => {
        setPending((current) => current.filter((id) => id !== item.id));
      });
  };

  const runGroup = (action: ActionName): void => {
    if (token === null) {
      return;
    }
    const targets = managed
      .map((id) => store.getItem(id)?.snapshot)
      .filter((snapshot): snapshot is ManagedItemSnapshot => snapshot !== undefined && snapshot.family === 'managed');
    void Promise.all(
      targets.map(async (snapshot) => {
        const call = await postManagedAction(token, snapshot.id, action);
        if (call.result !== null) {
          return call.result;
        }
        return {
          id: snapshot.id,
          action,
          accepted: false,
          code: 'group_endpoint_unavailable',
          detail: call.errorMessage ?? `控制器未提供分组接口：单条 ${action} 回退到逐条调用失败`,
          identity: null,
          exitCode: null,
        } satisfies ManagementResult;
      }),
    ).then((results) => {
      setLog({ action, results, error: null });
    });
  };

  const commands: RowCommands = {
    pending,
    run: (item, action) => {
      if (action === 'start' || action === 'stop' || action === 'restart') {
        runOne(item, action);
      }
    },
  };

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>托管启动</h1>
        </div>
        <div className="page-tools">
          <input
            className="search"
            type="search"
            value={query}
            placeholder="搜索托管服务"
            aria-label="搜索托管服务"
            onChange={(event) => setQuery(event.target.value)}
          />
          <SortControl preference={sortPreference} onChange={setSortPreference} />
          <button type="button" className="btn btn-primary" onClick={() => openWizard('create', null)}>
            新增
          </button>
        </div>
      </header>

      <div className="groupbar">
        <span className="groupbar-label">分组操作</span>
        <button type="button" className="btn btn-sm" onClick={() => runGroup('start')}>
          全部启动
        </button>
        <button type="button" className="btn btn-sm" onClick={() => runGroup('stop')}>
          全部停止
        </button>
        <button type="button" className="btn btn-sm" onClick={() => runGroup('restart')}>
          全部重启
        </button>
        <span className="muted small">逐条返回结果，失败项单独列出原因。</span>
      </div>

      {log === null ? null : <GroupResults log={log} onDismiss={() => setLog(null)} />}

      <GroupedList
        store={store}
        ids={managed}
        commands={commands}
        groupOf={() => 'managed'}
        groupOrder={managedGroup}
        emptyText="还没有托管服务。点击「新增」登记第一个。"
        sort={sortPreference}
      />

      {stopping === null ? null : (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="确认停止外部进程">
          <div className="wizard wizard-narrow">
            <header className="wizard-head">
              <h2>确认停止「{stopping.definition.label}」</h2>
              <CloseButton label="关闭" onClick={() => setStopping(null)} />
            </header>
            <div className="wizard-body">
              <p>
                这一项由外部启动，不受控制器监督。将终止它当前归属的进程：
                {stopping.processes.length === 0 ? '（没有进程）' : stopping.processes.map((process) => `pid ${process.pid}`).join('、')}。
                停止后需要用启动按钮重新拉起受监督的实例。
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    const item = stopping;
                    setStopping(null);
                    stopExternal(item);
                  }}
                >
                  确认停止
                </button>
                <button type="button" className="btn" onClick={() => setStopping(null)}>
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function actionLabel(action: ActionName): string {
  return action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启';
}

function GroupResults({
  log,
  onDismiss,
}: {
  readonly log: { readonly action: ActionName; readonly results: readonly ManagementResult[]; readonly error: string | null };
  readonly onDismiss: () => void;
}): React.JSX.Element {
  const ok = log.results.filter((result) => result.accepted);
  const failed = log.results.filter((result) => !result.accepted);
  return (
    <section className="results" aria-live="polite">
      <header className="results-head">
        <h3>
          {actionLabel(log.action)}：成功 {ok.length} 项，失败 {failed.length} 项
        </h3>
        <button type="button" className="btn btn-sm" onClick={onDismiss}>
          收起
        </button>
      </header>
      {log.error !== null ? <p className="warn-line">{log.error}</p> : null}
      <ul className="result-list">
        {log.results.map((result) => (
          <li key={`${result.id}-${result.action}`} className={result.accepted ? 'result-ok' : 'result-err'}>
            <b>{result.id}</b>
            <span>{result.accepted ? '成功' : `失败${result.code !== null ? `（${result.code}）` : ''}`}</span>
            <span className="result-detail">{result.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

