import { createConnection } from 'node:net';

const CONNECT_TIMEOUT_MS = 750;

export interface PortProbeResult {
  readonly bound: boolean;
  readonly detail: string;
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolveProbe) => {
    const socket = createConnection({ host, port });
    let settled = false;
    const finish = (bound: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolveProbe(bound);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function probePort(host: string, port: number): Promise<PortProbeResult> {
  if (await canConnect(host, port)) {
    return {
      bound: true,
      detail: `${host}:${port} 上已有程序在接受连接`,
    };
  }
  return { bound: false, detail: `${host}:${port} 空闲` };
}
