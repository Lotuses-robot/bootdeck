import { createContext, useContext } from 'react';
import type { ConsoleStore, ReceiptEntry } from './store';
import type { WizardMode } from './Wizard';

export interface AppContextValue {
  readonly store: ConsoleStore;
  readonly token: string | null;
  readonly elevated: boolean;
  readonly openDetail: (itemId: string) => void;
  readonly go: (path: string) => void;
  readonly openWizard: (mode: WizardMode, itemId: string | null) => void;
  readonly addReceipt: (entry: Omit<ReceiptEntry, 'key'>) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (value === null) {
    throw new Error('AppContext is not mounted');
  }
  return value;
}
