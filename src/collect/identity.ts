import { createHash } from 'node:crypto';
import type { RawProcess } from './types.ts';

const SEPARATOR = '\u0000';

export function commandFingerprint(parts: readonly (string | null | undefined)[]): string {
  const normalized = parts.map((part) => (part === null || part === undefined ? '' : part.trim())).join(SEPARATOR);
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 32);
}

export function processFingerprint(process: RawProcess): string {
  return commandFingerprint([process.name, String(process.pid), String(process.startedAtTicks ?? '')]);
}

export function processKey(pid: number, startedAtTicks: number | null): string {
  return `${pid}|${startedAtTicks === null ? 'unknown' : String(startedAtTicks)}`;
}

export function autostartIdentityKey(source: string, scope: string, detail: string): string {
  const digest = createHash('sha256').update(`${source}${SEPARATOR}${scope}${SEPARATOR}${detail}`, 'utf8').digest('hex');
  return `${source}:${scope}:${digest.slice(0, 16)}`;
}

export function managedIdentityKey(id: string): string {
  return `managed:${id}`;
}

