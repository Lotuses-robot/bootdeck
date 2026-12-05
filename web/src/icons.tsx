import type { RunIdentity, SupervisionMode, TemplateKey } from './types';

const PATHS = {
  close: 'M5 5l10 10M15 5L5 15',
  service:
    'M10 7.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M15.1 4.9l-1.4 1.4M6.3 13.7l-1.4 1.4',
  window: 'M3 4.6h14v10.8H3zM3 8.1h14M5.6 6.3h.6',
  shield: 'M10 2.6l6.2 2.4v5.1c0 3.6-2.6 6.2-6.2 7.3-3.6-1.1-6.2-3.7-6.2-7.3V5z',
  shieldCheck:
    'M10 2.6l6.2 2.4v5.1c0 3.6-2.6 6.2-6.2 7.3-3.6-1.1-6.2-3.7-6.2-7.3V5zM7.4 9.9l1.9 1.9 3.4-3.6',
  shieldStar:
    'M10 2.6l6.2 2.4v5.1c0 3.6-2.6 6.2-6.2 7.3-3.6-1.1-6.2-3.7-6.2-7.3V5zM10 6.7l1.1 2.2 2.4.3-1.8 1.7.5 2.4-2.2-1.2-2.2 1.2.5-2.4-1.8-1.7 2.4-.3z',
  lock: 'M5.4 9h9.2v7.4H5.4zM7.3 9V6.9a2.7 2.7 0 0 1 5.4 0V9',
  user: 'M10 4.3a2.9 2.9 0 1 0 0 5.8 2.9 2.9 0 0 0 0-5.8M4.4 16.6c0-3.1 2.5-5 5.6-5s5.6 1.9 5.6 5',
  eye: 'M2.4 10S5.2 5.4 10 5.4 17.6 10 17.6 10 14.8 14.6 10 14.6 2.4 10 2.4 10M10 8.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8',
  detached: 'M3.4 10h4.2M12.4 10h4.2M9.6 6.4L8 10l1.6 3.6M10.4 6.4L12 10l-1.6 3.6',
  custom: 'M3.4 6.2h4.4M12.2 6.2h4.4M3.4 13.8h8.4M15.6 13.8h1M10 4.1v4.2M13.4 11.7v4.2',
} as const;

type GlyphName = keyof typeof PATHS;

export function Glyph({ name }: { readonly name: GlyphName }): React.JSX.Element {
  return (
    <svg className="glyph" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const TEMPLATE_GLYPHS: Readonly<Record<TemplateKey, GlyphName>> = {
  background: 'service',
  gui: 'window',
  admin: 'shield',
  sandbox: 'lock',
};

const IDENTITY_GLYPHS: Readonly<Record<RunIdentity, GlyphName>> = {
  user: 'user',
  restricted: 'shieldCheck',
  low: 'lock',
  elevated: 'shieldStar',
};

const SUPERVISION_GLYPHS: Readonly<Record<SupervisionMode, GlyphName>> = {
  supervised: 'eye',
  detached: 'detached',
};

export function templateGlyph(key: TemplateKey | null): GlyphName {
  return key === null ? 'custom' : TEMPLATE_GLYPHS[key];
}

export function identityGlyph(identity: RunIdentity): GlyphName {
  return IDENTITY_GLYPHS[identity];
}

export function supervisionGlyph(supervision: SupervisionMode): GlyphName {
  return SUPERVISION_GLYPHS[supervision];
}

export function CloseButton({
  label,
  onClick,
  ghost = false,
  disabled = false,
  className = '',
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly ghost?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={`btn btn-icon${ghost ? ' btn-ghost' : ''}${className.length > 0 ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Glyph name="close" />
    </button>
  );
}