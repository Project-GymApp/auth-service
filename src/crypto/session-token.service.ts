import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTHeaderParameters } from 'jose';
import { parseAs } from '../common/validation/parse-as';
import { ClientSessionClaimsDto } from './dto/client-session-claims.dto';
import { SessionClaimsDto } from './dto/session-claims.dto';
import type { SessionClaims } from './interfaces/session-claims.interface';
import type { VerifiedClientSession, VerifiedSession } from './interfaces/verified-session.interface';
import type { SigningKeys } from './signing-keys.service';

/**
 * Access tokens. RS256, claims exactly as the platform fixes them, nothing
 * more. The verifier pins RS256 and this issuer:
 * `alg: none`, HS256 keyed with the public key, or any other algorithm is
 * refused before a signature is looked at - the algorithm-confusion class of
 * defect is why this is jose and not hand-written.
 */
export const ISSUER = 'virtue-auth';
const ALG = 'RS256';

export class SessionTokens {
  constructor(
    private readonly keys: SigningKeys,
    private readonly ttlSeconds: number,
  ) {}

  /** A staff session carries `staff` and `perms`; a client session carries `client` and nothing else (013). */
  async issue(claims: SessionClaims): Promise<string> {
    const { kid, privateKey } = this.keys.signer;
    const body =
      'clientId' in claims
        ? { tenant: claims.tenantId, client: claims.clientId }
        : { tenant: claims.tenantId, staff: claims.staffId, perms: [...claims.perms] };
    return new SignJWT(body)
      .setProtectedHeader({ alg: ALG, kid, typ: 'JWT' })
      .setIssuer(ISSUER)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlSeconds}s`)
      .setJti(randomUUID())
      .sign(privateKey);
  }

  /** Throws on anything but a valid, unexpired RS256 staff session from this issuer with exactly-shaped claims. */
  async verify(token: string): Promise<VerifiedSession> {
    const payload = await this.verified(token);
    if (payload.client !== undefined) throw new Error('not a staff session');
    const c = parseAs(SessionClaimsDto, payload);
    return { tenantId: c.tenant, userId: c.sub, staffId: c.staff, perms: c.perms, jti: c.jti, exp: c.exp };
  }

  /** A client session (013): `client`, and neither `staff` nor `perms` - a token naming both profiles is refused. */
  async verifyClient(token: string): Promise<VerifiedClientSession> {
    const payload = await this.verified(token);
    if (payload.staff !== undefined || payload.perms !== undefined) throw new Error('not a client session');
    const c = parseAs(ClientSessionClaimsDto, payload);
    return { tenantId: c.tenant, userId: c.sub, clientId: c.client, jti: c.jti, exp: c.exp };
  }

  private async verified(token: string): Promise<Record<string, unknown>> {
    const { payload } = await jwtVerify(
      token,
      (header: JWTHeaderParameters) => {
        const key = header.kid ? this.keys.publicKey(header.kid) : undefined;
        if (!key) throw new Error('unknown signing key');
        return key;
      },
      { algorithms: [ALG], issuer: ISSUER },
    );
    // A service token is never a session. It lacks `tenant` anyway;
    // refusing on token_use too means that does not rest on an accident.
    if (payload.token_use !== undefined) throw new Error('not a session');
    return payload as Record<string, unknown>;
  }
}
