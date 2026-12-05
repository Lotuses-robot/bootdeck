import { useCallback, useEffect, useState } from 'react';

export interface RouteSpec {
  readonly key: string;
  readonly path: string;
  readonly title: string;
}

export const ROUTES: readonly RouteSpec[] = [
  { key: 'host', path: '/status/host', title: '主机概览' },
  { key: 'ports', path: '/status/ports', title: '端口查询' },
  { key: 'anomalies', path: '/status/anomalies', title: '异常汇总' },
  { key: 'managed', path: '/startup/managed', title: '托管启动' },
  { key: 'system', path: '/startup/system', title: '系统启动' },
  { key: 'tasks', path: '/tasks', title: '计划任务' },
  { key: 'settings', path: '/settings', title: '设置' },
];

export const DEFAULT_ROUTE: RouteSpec = ROUTES[0] as RouteSpec;

const ROUTE_BY_PATH = new Map(ROUTES.map((route) => [route.path, route]));

function hashPath(): string {
  const raw = window.location.hash;
  if (raw.startsWith('#/')) {
    return raw.slice(1);
  }
  return raw === '#' ? '/' : raw;
}

export function routeFromLocation(): RouteSpec {
  return ROUTE_BY_PATH.get(hashPath()) ?? DEFAULT_ROUTE;
}

export function navigate(path: string): void {
  if (hashPath() === path) {
    return;
  }
  window.location.hash = `#${path}`;
}

export interface RouteState {
  readonly route: RouteSpec;
  readonly go: (path: string) => void;
}

export function useRoute(): RouteState {
  const [route, setRoute] = useState<RouteSpec>(routeFromLocation);
  useEffect(() => {
    const onHash = (): void => {
      setRoute(routeFromLocation());
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
    };
  }, []);
  const go = useCallback((path: string) => {
    navigate(path);
  }, []);
  return { route, go };
}
