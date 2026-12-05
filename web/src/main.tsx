import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { fetchSnapshot, readStoredToken } from './api';
import { ConsoleStore } from './store';
import { DEFAULT_ROUTE } from './router';
import type { IncrementalFrame, SnapshotView } from './types';
import './styles.css';

const RECONNECT_DELAY_MS = 3000;

function bootstrap(): void {
  const rootElement = document.getElementById('root');
  if (rootElement === null) {
    throw new Error('缺少 #root 挂载点');
  }
  if (window.location.hash === '') {
    window.location.hash = `#${DEFAULT_ROUTE.path}`;
  }

  const store = new ConsoleStore();
  const root = createRoot(rootElement);
  const token = readStoredToken();
  let source: EventSource | null = null;
  let retrying = false;
  let activeView: SnapshotView = 'notable';

  const render = (): void => {
    root.render(
      <StrictMode>
        <App store={store} token={token} />
      </StrictMode>,
    );
  };

  const closeSource = (): void => {
    if (source !== null) {
      source.close();
      source = null;
    }
  };

  const scheduleRetry = (): void => {
    if (retrying) {
      return;
    }
    retrying = true;
    window.setTimeout(() => {
      retrying = false;
      void sync();
    }, RECONNECT_DELAY_MS);
  };

  const openEvents = (): void => {
    if (token === null) {
      return;
    }
    closeSource();
    const events = new EventSource(`/api/events?view=${activeView}&token=${encodeURIComponent(token)}`);
    source = events;

    events.addEventListener('open', () => {
      store.setConnection('open', null);
    });

    events.addEventListener('hello', (event) => {
      const payload = JSON.parse((event as MessageEvent<string>).data) as { revision?: number };
      if (typeof payload.revision === 'number' && payload.revision > store.getRevision()) {
        void sync();
      }
    });

    events.addEventListener('frame', (event) => {
      const frame = JSON.parse((event as MessageEvent<string>).data) as IncrementalFrame;
      store.applyFrame(frame);
    });

    events.addEventListener('error', () => {
      if (events.readyState === EventSource.CLOSED) {
        closeSource();
        store.setConnection('reconnecting', '事件流已关闭，正在重连');
        scheduleRetry();
      } else {
        store.setConnection('reconnecting', '事件流中断，正在重连');
      }
    });
  };

  const sync = async (): Promise<void> => {
    if (token === null) {
      return;
    }
    try {
      const snapshot = await fetchSnapshot(token, activeView);
      store.reset(snapshot);
      closeSource();
      openEvents();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      store.setConnection('reconnecting', `连接控制器失败：${detail}`);
      scheduleRetry();
    }
  };

  store.onViewRequest((view) => {
    if (view === activeView) {
      return;
    }
    activeView = view;
    void sync();
  });

  render();

  if (token === null) {
    store.setConnection('unauthorized', '地址中缺少访问令牌（?token=…），请使用控制器启动时输出的链接。');
    return;
  }

  void sync();
}

bootstrap();
