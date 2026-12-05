import { useMemo, useState } from 'react';
import { GroupedList, type GroupSpec } from '../GroupedList';
import type { RowCommands } from '../ItemRow';
import { postAutostart, postItemProcess } from '../api';
import { useIds } from '../hooks';
import { CloseButton } from '../icons';
import { SortControl, useSortPreference } from '../sort';
import type { ConsoleStore } from '../store';
import { useApp } from '../ui';
import type { ManagedItemSnapshot } from '../types';

const groups: readonly GroupSpec[] = [
  { key: 'run-key', title: '注册表 Run', note: 'HKCU / HKLM 的自启值' },
  { key: 'startup-folder', title: '启动文件夹', note: '用户与公共启动目录中的快捷方式与脚本' },
  { key: 'logon-task', title: '计划任务', note: '登录或开机触发的计划任务' },
  { key: 'auto-service', title: 'Windows 服务', note: '自动启动的服务，v1 只读' },
];

function groupOf(snapshot: ManagedItemSnapshot): string {
  if (snapshot.source === 'run-once-key') {
    return 'run-key';
  }
  if (snapshot.source === 'managed') {
    return 'managed';
  }
  return snapshot.source;
}

export function SystemPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const ids = useIds(store);
  const { token, addReceipt } = useApp();
  const [query, setQuery] = useState('');
  const [sortPreference, setSortPreference] = useSortPreference();
  const [pending, setPending] = useState<readonly string[]>([]);
  const [confirming, setConfirming] = useState<{ item: ManagedItemSnapshot; action: 'enable' | 'disable' } | null>(null);
  const [stopping, setStopping] = useState<ManagedItemSnapshot | null>(null);

  const adopted = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return ids.filter((id) => {
      const snapshot = store.getItem(id)?.snapshot;
      if (snapshot === undefined || snapshot.family !== 'adopted') {
        return false;
      }
      if (needle.length === 0) {
        return true;
      }
      return (
        snapshot.definition.label.toLowerCase().includes(needle) ||
        (snapshot.definition.command ?? '').toLowerCase().includes(needle) ||
        snapshot.definition.sourceDetail.toLowerCase().includes(needle)
      );
    });
  }, [ids, store, query]);

  const applyToggle = (item: ManagedItemSnapshot, action: 'enable' | 'disable', confirm: boolean): void => {
    if (token === null) {
      return;
    }
    setPending((current) => [...current, item.id]);
    void postAutostart(token, item.id, action, confirm)
      .then((result) => {
        addReceipt({
          receipt: result.receipt,
          itemId: item.id,
          label: item.definition.label,
          action: action === 'enable' ? '启用' : '停用',
          accepted: result.receipt?.accepted === true,
          detail: result.receipt?.detail ?? `${result.errorCode ?? '错误'}：${result.errorMessage ?? ''}`,
          at: Date.now(),
        });
      })
      .finally(() => {
        setPending((current) => current.filter((id) => id !== item.id));
      });
  };

  const applyProcess = (item: ManagedItemSnapshot, action: 'start' | 'stop', confirm: boolean): void => {
    if (token === null) {
      return;
    }
    setPending((current) => [...current, item.id]);
    void postItemProcess(token, item.id, action, confirm)
      .then((decision) => {
        const result = decision.result;
        addReceipt({
          receipt: null,
          itemId: item.id,
          label: item.definition.label,
          action: action === 'start' ? '启动' : '停止',
          accepted: result?.accepted === true,
          detail:
            result?.detail ??
            (decision.confirmationRequired
              ? '需要确认后才能停止'
              : (decision.errorMessage ?? (decision.errors.length > 0 ? decision.errors.join('；') : `HTTP ${decision.status}`))),
          at: Date.now(),
        });
      })
      .finally(() => {
        setPending((current) => current.filter((id) => id !== item.id));
      });
  };

  const commands: RowCommands = {
    pending,
    processControl: true,
    run: (item, action) => {
      if (action === 'start') {
        applyProcess(item, 'start', false);
        return;
      }
      if (action === 'stop') {
        if (item.capabilities.stop) {
          setStopping(item);
        }
        return;
      }
      if (action !== 'enable' && action !== 'disable') {
        return;
      }
      if (item.autostartTarget?.scope === 'machine' || item.provenance === 'microsoft') {
        setConfirming({ item, action });
        return;
      }
      applyToggle(item, action, false);
    },
  };

  const readableOnly = ids.filter((id) => {
    const snapshot = store.getItem(id)?.snapshot;
    return snapshot !== undefined && snapshot.family === 'adopted' && snapshot.source === 'auto-service';
  }).length;

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>系统启动</h1>
        </div>
        <div className="page-tools">
          <input
            className="search"
            type="search"
            value={query}
            placeholder="搜索名称、命令或来源"
            aria-label="搜索系统启动项"
            onChange={(event) => setQuery(event.target.value)}
          />
          <SortControl preference={sortPreference} onChange={setSortPreference} />
          <span className="muted small">
            {adopted.length} 项 · 其中 {readableOnly} 个服务只读
          </span>
        </div>
      </header>
      <GroupedList
        store={store}
        ids={adopted}
        commands={commands}
        groupOf={groupOf}
        groupOrder={groups}
        emptyText="当前没有匹配的系统启动项。"
        sort={sortPreference}
      />

      {confirming === null ? null : (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="确认机器级写入">
          <div className="wizard wizard-narrow">
            <header className="wizard-head">
              <h2>确认{confirming.action === 'enable' ? '启用' : '停用'}机器级自启项</h2>
              <CloseButton label="关闭" onClick={() => setConfirming(null)} />
            </header>
            <div className="wizard-body">
              <p>
                将{confirming.action === 'enable' ? '启用' : '停用'}「<b>{confirming.item.definition.label}</b>
                」。
                {confirming.item.source === 'logon-task'
                  ? '这是一个计划任务；切换会改变它在下次登录或开机时的行为，写入后控制器会重新读取任务状态确认结果。'
                  : '这是机器级条目（HKLM 或公共启动目录），写入会改变所有用户下次登录时的行为。'}
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    applyToggle(confirming.item, confirming.action, true);
                    setConfirming(null);
                  }}
                >
                  确认写入
                </button>
                <button type="button" className="btn" onClick={() => setConfirming(null)}>
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {stopping === null ? null : (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="确认停止进程">
          <div className="wizard wizard-narrow">
            <header className="wizard-head">
              <h2>确认停止「{stopping.definition.label}」</h2>
              <CloseButton label="关闭" onClick={() => setStopping(null)} />
            </header>
            <div className="wizard-body">
              <p>
                将终止这一项当前归属的进程：
                {stopping.processes.length === 0 ? '（没有进程）' : stopping.processes.map((process) => `pid ${process.pid}`).join('、')}。
                停止后它不会自动恢复，需要再次点击启动。
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    applyProcess(stopping, 'stop', true);
                    setStopping(null);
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
