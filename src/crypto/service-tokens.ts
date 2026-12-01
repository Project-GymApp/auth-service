import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { GRANTS } from '../service-credentials/grants';
import { ISSUER } from './session-token';
import type { SigningKeys } from './signing-keys';

/**
 * Service tokens (001 C21, research R-018). Signed by the same key as
 * sessions and published in the same JWKS (C13), so a called service verifies
 * one locally exactly as it verifies a session - it never calls this service.
 *
 * Never interchangeable with a session (FR-104): `typ: svc+jwt` and
 * `token_use: service`, and no `tenant`, `staff` or `perms`, which every
 * tenant-scoped API requires.
 */
export const SERVICE_TOKEN_TTL_SECONDS = 300;

export interface ServiceToken {
  readonly token: string;
  readonly expiresIn: number;
}

export class ServiceTokens {
  constructor(private readonly keys: SigningKeys) {}

  async issue(client: string, audience: string, scopes: readonly string[]): Promise<ServiceToken> {
    const { kid, privateKey } = this.keys.signer;
    const token = await new SignJWT({ scope: scopes.join(' '), token_use: 'service' })
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'svc+jwt' })
      .setIssuer(ISSUER)
      .setSubject(client)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${SERVICE_TOKEN_TTL_SECONDS}s`)
      .setJti(randomUUID())
      .sign(privateKey);
    return { token, expiresIn: SERVICE_TOKEN_TTL_SECONDS };
  }
}

/**
 * This service's own credentials for its outbound calls (FR-105). It holds the
 * signing key, so it mints in-process - no request to itself - with exactly
 * the scopes C21's table gives `auth` at that audience, and reuses a token
 * until a minute before it expires.
 */
const RENEW_BEFORE_MS = 60_000;

export class OutboundCredentials {
  private readonly cache = new Map<string, { token: string; renewAt: number }>();

  constructor(
    private readonly tokens: ServiceTokens,
    private readonly now: () => number = Date.now,
  ) {}

  async bearer(audience: string): Promise<string> {
    const cached = this.cache.get(audience);
    if (cached && this.now() < cached.renewAt) return cached.token;
    const grant = GRANTS.find((g) => g.client === 'auth' && g.audience === audience);
    if (!grant) throw new Error(`C21 gives auth nothing at ${audience}`);
    const { token, expiresIn } = await this.tokens.issue('auth', audience, grant.scopes);
    this.cache.set(audience, { token, renewAt: this.now() + expiresIn * 1000 - RENEW_BEFORE_MS });
    return token;
  }
}
