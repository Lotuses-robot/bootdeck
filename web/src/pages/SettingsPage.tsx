import { formatDateTime } from '../format';
import { useHealth } from '../hooks';
import type { ConsoleStore } from '../store';
import { useApp } from '../ui';

export function SettingsPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const health = useHealth(store);
  const { token } = useApp();

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>设置</h1>
        </div>
      </header>
      <section className="panel">
        <header className="panel-head">
          <h2>控制器</h2>
        </header>
        <dl className="facts">
          <dt>访问方式</dt>
          <dd className="mono wrap">
            http://127.0.0.1:{window.location.port} · 令牌 {token === null ? '缺失' : '已载入'}
          </dd>
          <dt>能力</dt>
          <dd>
            {health?.capabilities.elevated === true ? '管理员令牌' : '受限令牌'} · 可写范围{' '}
            {health?.capabilities.writableScopes.join(' / ') ?? '—'} · 用户 {health?.capabilities.user ?? '—'}
          </dd>
          <dt>开机任务</dt>
          <dd className="mono wrap">{health?.boot.taskFullName ?? '—'}</dd>
          <dt>子进程回收</dt>
          <dd>
            {health?.reaping.killOnClose === true ? 'Job Object 已启用 KILL_ON_JOB_CLOSE' : '未启用'}
            {health?.reaping.lastError !== null && health?.reaping.lastError !== undefined ? (
              <span className="warn-inline">最近错误：{health.reaping.lastError}</span>
            ) : null}
          </dd>
          <dt>最后快照</dt>
          <dd className="mono">{formatDateTime(health?.lastFastSampleAt ?? null)}</dd>
        </dl>
      </section>
      <div className="page-foot">
        <a
          className="link-btn"
          href={token === null ? '/docs/UI.html' : `/docs/UI.html?token=${encodeURIComponent(token)}`}
          target="_blank"
          rel="noreferrer"
        >
          界面说明与规则
        </a>
      </div>
      <div className="notice">
        令牌保存在本机配置文件与浏览器 localStorage 中，具有页面脚本权限的浏览器扩展可以读取它；重新打开页面请使用控制器启动时输出的带 token 链接。
      </div>
    </section>
  );
}
