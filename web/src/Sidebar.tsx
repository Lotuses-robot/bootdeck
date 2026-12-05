import { ROUTES, type RouteState } from './router';

const GROUPS: readonly { readonly title: string; readonly keys: readonly string[] }[] = [
  { title: '状态监测', keys: ['host', 'ports', 'anomalies'] },
  { title: '启动项', keys: ['managed', 'system'] },
  { title: '', keys: ['tasks', 'settings'] },
];

export function Sidebar({ state }: { state: RouteState }): React.JSX.Element {
  const byKey = new Map(ROUTES.map((route) => [route.key, route]));
  return (
    <nav className="rail" aria-label="主导航">
      <div className="rail-brand">
        <span className="rail-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M7 22 L12 15 L16 19 L25 9"
              stroke="#5cc8a1"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <div>
          <div className="rail-title">启动控制器</div>
          <div className="rail-sub">开机自启与资源</div>
        </div>
      </div>
      {GROUPS.map((group) => (
        <div className="rail-group" key={group.title || 'root'}>
          {group.title.length > 0 ? <div className="rail-group-title">{group.title}</div> : null}
          {group.keys.map((key) => {
            const route = byKey.get(key);
            if (route === undefined) {
              return null;
            }
            const active = route.key === state.route.key;
            return (
              <button
                key={route.key}
                type="button"
                className={`rail-item ${active ? 'rail-item-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => state.go(route.path)}
              >
                {route.title}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
