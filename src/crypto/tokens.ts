import { createHash, randomBytes } from 'node:crypto';
import { Capability } from '../common/sensitive/capability';
import { RefreshToken } from '../common/sensitive/refresh-token';
import { SessionToken } from '../common/sensitive/session-token';
import type { Sensitive } from '../common/sensitive/sensitive';

const RANDOM_BYTES = 32;
const TENANT_BYTES = 16;

export function newCapability(): Capability {
  return new Capability(randomBytes(RANDOM_BYTES).toString('base64url'));
}

export function newSessionToken(): SessionToken {
  return new SessionToken(randomBytes(RANDOM_BYTES).toString('base64url'));
}

export function newRefreshToken(tenantId: string): RefreshToken {
  const tenant = Buffer.from(tenantId.replace(/-/g, ''), 'hex');
  if (tenant.length !== TENANT_BYTES) throw new Error('tenant id must be a uuid');
  return new RefreshToken(Buffer.concat([tenant, randomBytes(RANDOM_BYTES)]).toString('base64url'));
}

export function splitTenant(token: RefreshToken): string | undefined {
  const raw = token.reveal();
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return undefined;
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== TENANT_BYTES + RANDOM_BYTES) return undefined;
  const hex = bytes.subarray(0, TENANT_BYTES).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function sha256(value: Sensitive): Buffer {
  return createHash('sha256').update(value.reveal()).digest();
}

export function sha256Hex(value: Sensitive): string {
  return sha256(value).toString('hex');
}
