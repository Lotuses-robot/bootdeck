import type { ManagedItemSnapshot, Provenance } from './types.ts';

function normalizePath(value: string): string {
  return value.replace(/["']/g, '').replace(/\//g, '\\').toLowerCase();
}

function windowsRoot(): string {
  const configured = process.env['SystemRoot'] ?? process.env['windir'] ?? 'C:\\Windows';
  return normalizePath(configured).replace(/\\+$/, '');
}

export function classifyProvenance(executablePath: string | null, taskPath: string | null): Provenance {
  if (taskPath !== null && normalizePath(taskPath).startsWith('\\microsoft\\')) {
    return 'microsoft';
  }
  if (executablePath === null) {
    return 'unknown';
  }
  const path = normalizePath(executablePath).replace(/^\\\\\?\\/, '').replace(/^\?\\/, '');
  const root = windowsRoot();
  if (path.startsWith('\\systemroot\\') || path.startsWith('%windir%') || path.startsWith('%systemroot%')) {
    return 'microsoft';
  }
  if (path === root || path.startsWith(`${root}\\`)) {
    return 'microsoft';
  }
  if (path.startsWith('c:\\windows\\')) {
    return 'microsoft';
  }
  if (path.startsWith('c:\\programdata\\microsoft\\')) {
    return 'microsoft';
  }
  return 'third-party';
}

export function isNotable(item: ManagedItemSnapshot): boolean {
  return item.family === 'managed' || item.provenance !== 'microsoft';
}
