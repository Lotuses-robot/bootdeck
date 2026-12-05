import { formatClock, formatRelative } from './format';
import { useConnection, useHealth } from './hooks';
import type { ConsoleStore } from './store';
import type { BootSnapshot } from './types';

function healthLabel(status: 'ok' | 'degraded' | 'failing'): string {
  switch (status) {
    case 'ok':
      return '正常';
    case 'degraded':
      return '采集降级';
    case 'failing':
      return '采集失败';
  }
}

function gapText(gaps: { readonly fast: boolean; readonly medium: boolean; readonly slow: boolean }): string | null {
  const names: string[] = [];
  if (gaps.fast) {
    names.push('快档');
  }
  if (gaps.medium) {
    names.push('中档');
  }
  if (gaps.slow) {
    names.push('慢档');
  }
  return names.length === 0 ? null : `${names.join(' / ')}采样中断`;
}

function bootLabel(status: BootSnapshot['status']): { text: string; tone: string } {
  switch (status) {
    case 'registered-and-elevated':
      return { text: '开机任务已注册', tone: 'ok' };
    case 'not-registered':
      return { text: '开机任务未注册', tone: 'warn' };
    case 'registered-but-unelevated':
      return { text: '已注册但未以任务启动', tone: 'warn' };
    case 'registered-elsewhere':
      return { text: '开机任务异常', tone: 'err' };
    default:
      return { text: '开机任务状态未知', tone: 'warn' };
  }
}

export function HealthBanner({ store, now }: { store: ConsoleStore; now: number }): React.JSX.Element {
  const health = useHealth(store);
  const connection = useConnection(store);

  if (health === null) {
    return (
      <section className="banner banner-loading" role="status">
        <div className="banner-main">
          <span className="banner-dot" />
          <strong>正在连接控制器…</strong>
        </div>
        <p className="banner-detail">等待首个快照。此期间不显示任何条目，也不把状态当作已停止。</p>
      </section>
    );
  }

  const degraded = health.status !== 'ok';
  const gap = gapText(health.gaps);
  const hostDown = health.hostStatus !== 'ready';
  const boot = health.boot;
  const bootState = boot === undefined ? null : bootLabel(boot.status);
  const bootAnomaly = boot !== undefined && boot.status !== 'registered-and-elevated';
  const connectionNote =
    connection.state === 'unauthorized'
      ? '访问令牌无效，请使用带 token 的链接重新打开。'
      : connection.state === 'reconnecting'
        ? '事件流已断开，正在重连；页面显示的是最后一次成功收到的状态。'
        : connection.state === 'connecting'
          ? '正在建立事件流…'
          : null;

  return (
    <section className={`banner banner-${health.status}`} role="status" aria-live="polite">
      <div className="banner-main">
        <span className={`banner-dot tone-${health.status}`} />
        <strong className="banner-status">{healthLabel(health.status)}</strong>
        <span className="banner-sep" />
        <span className={`chip ${health.capabilities.elevated ? 'chip-ok' : 'chip-warn'}`}>
          {health.capabilities.elevated ? '已提权' : '未提权'}
        </span>
        {bootState !== null ? (
          <span className={`chip chip-${bootState.tone}`} title={boot?.detail ?? undefined}>
            {bootState.text}
          </span>
        ) : null}
        <span className="banner-user">用户 {health.capabilities.user || '未知'}</span>
        <span className="banner-sep" />
        <span className="banner-metric">
          最近采样 <b>{formatClock(health.lastFastSampleAt)}</b>
          <span className="muted">（{formatRelative(health.lastFastSampleAt, now)}）</span>
        </span>
        <span className="banner-sep" />
        <span className="banner-metric">
          采样轮次 <b>{health.samplingCycles}</b>
        </span>
        <span className="banner-sep" />
        <span className={`banner-host ${hostDown ? 'tone-warn' : ''}`}>
          主机 {health.hostStatus}
          {health.hostPid !== null ? ` · pid ${health.hostPid}` : ''}
          {health.hostRestarts > 0 ? ` · 重启 ${health.hostRestarts} 次` : ''}
        </span>
      </div>
      {degraded ? (
        <p className="banner-note banner-note-warn">
          {gap !== null
            ? `${gap}。中断区间的趋势以断口表示，条目不会被当作“零占用”，也不会显示为已停止。`
            : hostDown
              ? '采集主机当前不可用，条目的运行状态沿用最后一次可信观测，并标注为过期。'
              : '采集处于降级状态，部分条目可能过期。'}
        </p>
      ) : null}
      {health.lastError !== null ? (
        <p className="banner-note banner-note-error">最近错误：{health.lastError}</p>
      ) : null}
      {connectionNote !== null ? (
        <p className="banner-note banner-note-conn">
          {connectionNote}
          {connection.frames > 0 ? `（已接收 ${connection.frames} 个增量帧）` : ''}
        </p>
      ) : null}
      {!health.capabilities.elevated ? (
        <p className="banner-note banner-note-info">
          未提权运行：机器级自启项为只读，涉及 HKLM 或需要提权的操作会被禁用并标注原因。
        </p>
      ) : null}
      {bootAnomaly && boot !== undefined ? (
        <p className={`banner-note ${boot.anomalous ? 'banner-note-error' : 'banner-note-info'}`}>
          开机启动：{boot.detail}
          {boot.remedy.length > 0 ? `。${boot.remedy}` : ''}
        </p>
      ) : null}
    </section>
  );
}
