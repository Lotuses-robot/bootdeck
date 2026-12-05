import { useMemo, useState } from 'react';
import { formatClock } from '../format';
import { useHealth, useIds, usePorts, useRevision } from '../hooks';
import type { ConsoleStore } from '../store';
import type { PortObservation } from '../types';
import { useApp } from '../ui';

interface OwnerRef {
  readonly id: string;
  readonly label: string;
  readonly family: 'managed' | 'adopted';
}

interface PortRow {
  readonly key: string;
  readonly port: number;
  readonly protocol: 'tcp' | 'udp';
  readonly address: string;
  readonly pid: number;
  readonly processName: string | null;
  readonly owner: OwnerRef | null;
}

function ownerIndex(store: ConsoleStore, ids: readonly string[]): ReadonlyMap<number, OwnerRef> {
  const owners = new Map<number, OwnerRef>();
  for (const id of ids) {
    const snapshot = store.getItem(id)?.snapshot;
    if (snapshot === undefined) {
      continue;
    }
    const owner: OwnerRef = { id: snapshot.id, label: snapshot.definition.label, family: snapshot.family };
    for (const process of snapshot.processes) {
      const existing = owners.get(process.pid);
      if (existing === undefined || (existing.family !== 'managed' && owner.family === 'managed')) {
        owners.set(process.pid, owner);
      }
    }
  }
  return owners;
}

function matches(port: PortObservation, owner: OwnerRef | null, needle: string): boolean {
  if (needle.length === 0) {
    return true;
  }
  return (
    String(port.port).includes(needle) ||
    (port.processName ?? '').toLowerCase().includes(needle) ||
    port.address.toLowerCase().includes(needle) ||
    (owner?.label ?? '未归属').toLowerCase().includes(needle)
  );
}

export function PortsPage({ store }: { store: ConsoleStore }): React.JSX.Element {
  const ports = usePorts(store);
  const ids = useIds(store);
  const revision = useRevision(store);
  const health = useHealth(store);
  const { openDetail } = useApp();
  const [query, setQuery] = useState('');

  const owners = useMemo(() => ownerIndex(store, ids), [store, ids, revision]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const collected: PortRow[] = [];
    for (const port of ports) {
      const owner = owners.get(port.pid) ?? null;
      if (!matches(port, owner, needle)) {
        continue;
      }
      collected.push({
        key: `${port.protocol}-${port.address}-${port.port}-${port.pid}`,
        port: port.port,
        protocol: port.protocol,
        address: port.address,
        pid: port.pid,
        processName: port.processName,
        owner,
      });
    }
    collected.sort(
      (left, right) =>
        left.port - right.port ||
        left.protocol.localeCompare(right.protocol) ||
        left.address.localeCompare(right.address) ||
        left.pid - right.pid,
    );
    return collected;
  }, [ports, owners, query]);

  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>端口查询</h1>
        </div>
        <div className="page-tools">
          <input
            className="search"
            type="search"
            value={query}
            placeholder="搜索端口、进程、地址或归属对象"
            aria-label="搜索端口"
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className="muted small">
            {rows.length} / {ports.length} 个端口
          </span>
        </div>
      </header>

      <section className="panel">
        <header className="panel-head">
          <h2>监听端口</h2>
          <span className="muted small">TCP 监听与 UDP 绑定 · 按端口号升序 · 采集中档 {formatClock(health?.lastMediumSampleAt ?? null)}</span>
        </header>
        {ports.length === 0 ? (
          <p className="empty">还没有端口观测，等待中档采样完成。</p>
        ) : rows.length === 0 ? (
          <p className="empty">没有匹配的端口。</p>
        ) : (
          <div className="port-table-wrap">
            <table className="port-table">
              <thead>
                <tr>
                  <th>端口</th>
                  <th>协议</th>
                  <th>地址</th>
                  <th>进程</th>
                  <th>PID</th>
                  <th>归属对象</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const owner = row.owner;
                  return (
                    <tr
                      key={row.key}
                      className={owner === null ? 'port-row' : 'port-row port-row-owned'}
                      tabIndex={owner === null ? undefined : 0}
                      onClick={owner === null ? undefined : () => openDetail(owner.id)}
                      onKeyDown={
                        owner === null
                          ? undefined
                          : (event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                openDetail(owner.id);
                              }
                            }
                      }
                    >
                      <td className="mono port-number">{row.port}</td>
                      <td>
                        <span className="badge badge-muted">{row.protocol === 'tcp' ? 'TCP' : 'UDP'}</span>
                      </td>
                      <td className="mono">{row.address}</td>
                      <td className="mono">{row.processName ?? '—'}</td>
                      <td className="mono port-pid">{row.pid}</td>
                      <td>
                        {owner === null ? (
                          <span className="badge badge-muted">未归属</span>
                        ) : (
                          <span className="badge">{owner.label}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
