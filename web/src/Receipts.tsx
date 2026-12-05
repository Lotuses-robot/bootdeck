import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatClock } from './format';
import { useReceipts } from './hooks';
import { CloseButton } from './icons';
import type { ConsoleStore, ReceiptEntry } from './store';

interface ReceiptItem {
  readonly entry: ReceiptEntry;
  readonly leaving: boolean;
}

interface DockLayout {
  readonly offsets: ReadonlyMap<string, number>;
  readonly height: number;
}

function reconcileItems(previous: readonly ReceiptItem[], receipts: readonly ReceiptEntry[]): readonly ReceiptItem[] {
  const live = new Map(receipts.map((entry) => [entry.key, entry]));
  const known = new Set(previous.map((item) => item.entry.key));
  const next: ReceiptItem[] = [];
  for (const item of previous) {
    const entry = live.get(item.entry.key);
    if (entry === undefined) {
      next.push(item.leaving ? item : { entry: item.entry, leaving: true });
      continue;
    }
    next.push(entry === item.entry && !item.leaving ? item : { entry, leaving: false });
  }
  for (const entry of receipts) {
    if (!known.has(entry.key)) {
      next.push({ entry, leaving: false });
    }
  }
  if (next.length === previous.length && next.every((item, index) => item === previous[index])) {
    return previous;
  }
  return next;
}

export function Receipts({ store }: { store: ConsoleStore }): React.JSX.Element | null {
  const receipts = useReceipts(store);
  const [items, setItems] = useState<readonly ReceiptItem[]>([]);
  const listRef = useRef<HTMLUListElement | null>(null);
  const layoutRef = useRef<DockLayout | null>(null);

  useEffect(() => {
    setItems((previous) => reconcileItems(previous, receipts));
  }, [receipts]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) {
      layoutRef.current = null;
      return;
    }
    const nodes: HTMLElement[] = [];
    const offsets = new Map<string, number>();
    for (const child of Array.from(list.children)) {
      if (!(child instanceof HTMLElement)) {
        continue;
      }
      const key = child.getAttribute('data-receipt-key');
      if (key === null) {
        continue;
      }
      nodes.push(child);
      offsets.set(key, child.offsetTop);
    }
    const height = list.offsetHeight;
    const previous = layoutRef.current;
    if (previous !== null) {
      for (const node of nodes) {
        const key = node.getAttribute('data-receipt-key');
        if (key === null) {
          continue;
        }
        const before = previous.offsets.get(key);
        const after = offsets.get(key);
        if (before === undefined || after === undefined) {
          continue;
        }
        const delta = height - previous.height - (after - before);
        if (delta === 0) {
          continue;
        }
        node.style.transition = 'none';
        node.style.transform = `translateY(${delta}px)`;
        void node.offsetHeight;
        node.style.transition = '';
        node.style.transform = '';
      }
    }
    layoutRef.current = { offsets, height };
  }, [items]);

  const removeItem = useCallback((key: string) => {
    setItems((previous) => previous.filter((item) => item.entry.key !== key));
  }, []);

  if (items.length === 0) {
    return null;
  }

  return (
    <ul className="receipts" aria-live="polite" aria-label="操作回执" ref={listRef}>
      {items.map((item) => (
        <li
          key={item.entry.key}
          data-receipt-key={item.entry.key}
          className={`receipt ${item.entry.accepted ? 'receipt-ok' : 'receipt-err'}${item.leaving ? ' receipt-leaving' : ''}`}
          onAnimationEnd={(event) => {
            if (item.leaving && event.animationName === 'receipt-out') {
              removeItem(item.entry.key);
            }
          }}
        >
          <span className="receipt-icon" aria-hidden="true">
            {item.entry.accepted ? '✓' : '✕'}
          </span>
          <span className="receipt-body">
            <b>{item.entry.label}</b>
            <span className="muted">
              {item.entry.action} · {formatClock(item.entry.at)}
            </span>
            <span className="receipt-detail">{item.entry.detail}</span>
          </span>
          <CloseButton
            className="receipt-close"
            ghost
            label={`关闭回执：${item.entry.label} ${item.entry.action}`}
            disabled={item.leaving}
            onClick={() => store.dismissReceipt(item.entry.key)}
          />
        </li>
      ))}
    </ul>
  );
}
