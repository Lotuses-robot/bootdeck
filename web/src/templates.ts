import type { RunIdentity, SupervisionMode, TemplateKey } from './types';

export const TEMPLATE_ORDER: readonly TemplateKey[] = ['background', 'gui', 'admin', 'sandbox'];

export const TEMPLATE_LABELS: Readonly<Record<TemplateKey, string>> = {
  background: '后台服务',
  gui: 'GUI 应用',
  admin: '管理员服务',
  sandbox: '低权限沙箱',
};

export const CUSTOM_TEMPLATE_LABEL = '自定义';

export const TEMPLATE_COMBINATIONS: Readonly<Record<TemplateKey, { readonly identity: RunIdentity; readonly supervision: SupervisionMode }>> = {
  background: { identity: 'restricted', supervision: 'supervised' },
  gui: { identity: 'user', supervision: 'detached' },
  admin: { identity: 'elevated', supervision: 'supervised' },
  sandbox: { identity: 'low', supervision: 'supervised' },
};

export const IDENTITY_LABELS: Readonly<Record<RunIdentity, string>> = {
  user: '普通用户',
  restricted: '受限',
  low: '低权限',
  elevated: '管理员',
};

export const SUPERVISION_LABELS: Readonly<Record<SupervisionMode, string>> = {
  supervised: '受监督',
  detached: '独立',
};

export function templateKeyFor(identity: RunIdentity, supervision: SupervisionMode): TemplateKey | null {
  for (const key of TEMPLATE_ORDER) {
    const combination = TEMPLATE_COMBINATIONS[key];
    if (combination.identity === identity && combination.supervision === supervision) {
      return key;
    }
  }
  return null;
}

export function templateFactsFor(key: TemplateKey): string {
  const combination = TEMPLATE_COMBINATIONS[key];
  return `${IDENTITY_LABELS[combination.identity]} · ${SUPERVISION_LABELS[combination.supervision]}`;
}

export function templateLabelFor(key: TemplateKey | null): string {
  return key === null ? CUSTOM_TEMPLATE_LABEL : TEMPLATE_LABELS[key];
}