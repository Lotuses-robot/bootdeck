import type { RunIdentity, SupervisionMode } from './schema.ts';

export type TemplateKey = 'background' | 'gui' | 'admin' | 'sandbox';

const TEMPLATE_BY_COMBINATION: Readonly<Record<RunIdentity, Readonly<Record<SupervisionMode, TemplateKey | null>>>> = {
  restricted: { supervised: 'background', detached: null },
  user: { supervised: null, detached: 'gui' },
  elevated: { supervised: 'admin', detached: null },
  low: { supervised: 'sandbox', detached: null },
};

export function templateKeyFor(identity: RunIdentity, supervision: SupervisionMode): TemplateKey | null {
  return TEMPLATE_BY_COMBINATION[identity][supervision];
}
