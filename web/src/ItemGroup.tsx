import { useState } from 'react';
import { ItemRow, type RowCommands } from './ItemRow';
import type { ConsoleStore } from './store';

export interface ItemGroupProps {
  readonly store: ConsoleStore;
  readonly title: string;
  readonly note: string;
  readonly ids: readonly string[];
  readonly commands: RowCommands;
  readonly defaultOpen: boolean;
}

export function ItemGroup({ store, title, note, ids, commands, defaultOpen }: ItemGroupProps): React.JSX.Element | null {
  const [open, setOpen] = useState(defaultOpen);
  if (ids.length === 0) {
    return null;
  }
  return (
    <section className="group" data-group={title}>
      <button
        type="button"
        className="group-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`caret ${open ? 'caret-open' : ''}`} aria-hidden="true" />
        <span className="group-title">{title}</span>
        <span className="group-count">{ids.length}</span>
        <span className="group-note">{note}</span>
      </button>
      {open ? (
        <div className="group-body">
          {ids.map((id) => (
            <ItemRow key={id} store={store} itemId={id} commands={commands} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
