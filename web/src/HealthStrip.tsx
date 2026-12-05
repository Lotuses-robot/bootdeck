import { useConnection, useHealth } from './hooks';
import type { ConsoleStore } from './store';
import { formatClock, formatRelative } from './format';
import { useNow } from './useNow';

function gapsOf(gaps: { readonly fast: boolean; readonly medium: boolean; readonly slow: boolean }): string | null {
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
  return names.length === 0 ? null : names.join(' / ');
}

export function HealthStrip({ store }: { store: ConsoleStore }): React.JSX.Element {
  const health = useHealth(store);
  const connection = useConnection(store);
  const now = useNow();

  if (health === null) {
    return (
      <div className="strip strip-wait" role="status">
        <span className="dot dot-stale" />
        <span>正在连接控制器，等待首个快照</span>
      </div>
    );
  }

  const gap = gapsOf(health.gaps);
  const connectionTone =
    connection.state === 'open' ? 'ok' : connection.state === 'connecting' ? 'stale' : 'warn';

  return (
    <div className={`strip strip-${health.status}`} role="status" aria-live="polite">
      <span className={`dot dot-${health.status === 'ok' ? 'ok' : health.status === 'degraded' ? 'warn' : 'err'}`} />
      <span className="strip-strong">
        {health.status === 'ok' ? '采集正常' : health.status === 'degraded' ? '采集降级' : '采集失败'}
      </span>
      <span className="strip-sep" />
      <span className="mini mini-inline">
        <span className={`dot dot-${connectionTone}`} aria-hidden="true" />
        事件流 {connection.state === 'open' ? '已连接' : connection.state === 'connecting' ? '连接中' : '重连中'}
      </span>
      <span className="strip-sep" />
      <span className="mini">
        最近快档 <b>{formatClock(health.lastFastSampleAt)}</b>（{formatRelative(health.lastFastSampleAt, now)}）
      </span>
      <span className="strip-sep" />
      <span className="mini">
        主机 <b>{health.hostStatus}</b>
        {health.hostPid !== null ? ` · pid ${health.hostPid}` : ''}
        {health.hostRestarts > 0 ? ` · 重启 ${health.hostRestarts} 次` : ''}
      </span>
      <span className="strip-sep" />
      <span className="mini">
        开机任务 <b>{health.boot.status === 'registered-and-elevated' ? '已注册并提权' : health.boot.anomalous ? '异常' : health.boot.status}</b>
      </span>
      {gap !== null ? (
        <span className="strip-gap" title="对应档位的采集周期被拖长或整段丢失，趋势以断口表示">
          {gap}采集中断
        </span>
      ) : null}
      {connection.state === 'reconnecting' ? (
        <span className="strip-gap">{connection.detail ?? '事件流中断，正在重连'}</span>
      ) : null}
      {connection.state === 'unauthorized' ? (
        <span className="strip-gap">{connection.detail ?? '访问令牌无效'}</span>
      ) : null}
    </div>
  );
}
