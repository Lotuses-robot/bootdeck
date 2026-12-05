import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function generateApiToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function tokensMatch(presented: string, expected: string): boolean {
  const left = Buffer.from(hashToken(presented), 'hex');
  const right = Buffer.from(hashToken(expected), 'hex');
  return timingSafeEqual(left, right);
}
