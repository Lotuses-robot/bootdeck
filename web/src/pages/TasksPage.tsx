import { useMemo, useState } from 'react';
import { GroupedList, type GroupSpec } from '../GroupedList';
import type { RowCommands } from '../ItemRow';
import { postAutostart } from '../api';
import { useIds } from '../hooks';
import { CloseButton } from '../icons';
import { SortControl, useSortPreference } from '../sort';
import type { ConsoleStore } from '../store';
import { useApp } from '../ui';
import type { ManagedItemSnapshot } from '../types';

const groups: readonly GroupSpec[] = [
  { key: 'logon-task', title: '登录 / 开机触发', note: '登录或开机触发的计划任务' },
  { key: 'other-task', title: '其他计划任务', note: '其余由任务计划程序登记的条目' },
];

function groupOf(snapshot: ManagedItemSnapshot): string {
  return snapshot.source === 'logon-task' ? 'logon-task' : 'other-task';
}

export function TasksPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const ids = useIds(store);
  const { token, addReceipt } = useApp();
  const [sortPreference, setSortPreference] = useSortPreference();
  const [pending] = useMemo(() => [[] as readonly string[], () => undefined] as const, []);
  const [confirming, setConfirming] = useState<{ item: ManagedItemSnapshot; action: 'enable' | 'disable' } | null>(null);

  const tasks = useMemo(
    () =>
      ids.filter((id) => {
        const snapshot = store.getItem(id)?.snapshot;
        return snapshot !== undefined && snapshot.source === 'logon-task';
      }),
    [ids, store],
  );

  const applyToggle = (item: ManagedItemSnapshot, action: 'enable' | 'disable', confirm: boolean): void => {
    if (token === null) {
      return;
    }
    void postAutostart(token, item.id, action, confirm).then((result) => {
      addReceipt({
        receipt: result.receipt,
        itemId: item.id,
        label: item.definition.label,
        action: action === 'enable' ? '启用' : '停用',
        accepted: result.receipt?.accepted === true,
        detail: result.receipt?.detail ?? `${result.errorCode ?? '错误'}：${result.errorMessage ?? ''}`,
        at: Date.now(),
      });
    });
  };

  const commands: RowCommands = {
    pending,
    run: (item, action) => {
      if (token === null || (action !== 'enable' && action !== 'disable')) {
        return;
      }
      if (item.provenance === 'microsoft') {
        setConfirming({ item, action });
        return;
      }
      applyToggle(item, action, false);
    },
  };

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>计划任务</h1>
        </div>
        <div className="page-tools">
          <SortControl preference={sortPreference} onChange={setSortPreference} />
          <span className="muted small">{tasks.length} 项</span>
        </div>
      </header>
      <GroupedList
        store={store}
        ids={tasks}
        commands={commands}
        groupOf={groupOf}
        groupOrder={groups}
        emptyText="当前没有计划任务条目。"
        sort={sortPreference}
      />

      {confirming === null ? null : (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="确认切换微软计划任务">
          <div className="wizard wizard-narrow">
            <header className="wizard-head">
              <h2>确认{confirming.action === 'enable' ? '启用' : '停用'}微软计划任务</h2>
              <CloseButton label="关闭" onClick={() => setConfirming(null)} />
            </header>
            <div className="wizard-body">
              <p>
                将{confirming.action === 'enable' ? '启用' : '停用'}「<b>{confirming.item.definition.label}</b>
                」。这是微软编写的计划任务，改变它可能影响系统功能；确认后写入并重新读取任务状态验证结果。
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
    </section>
  );
}
