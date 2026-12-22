import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTHeaderParameters } from 'jose';
import { parseAs } from '../common/validation/parse-as';
import { ClientSessionClaimsDto } from './dto/client-session-claims.dto';
import { SessionClaimsDto } from './dto/session-claims.dto';
import type { SessionClaims } from './interfaces/session-claims.interface';
import type { VerifiedClientSession, VerifiedSession } from './interfaces/verified-session.interface';
import type { SigningKeys } from './signing-keys.service';

export const ISSUER = 'virtue-auth';
const ALG = 'RS256';

export class SessionTokens {
  constructor(
    private readonly keys: SigningKeys,
    private readonly ttlSeconds: number,
  ) {}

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

  async verify(token: string): Promise<VerifiedSession> {
    const payload = await this.verified(token);
    if (payload.client !== undefined) throw new Error('not a staff session');
    const c = parseAs(SessionClaimsDto, payload);
    return { tenantId: c.tenant, userId: c.sub, staffId: c.staff, perms: c.perms, jti: c.jti, exp: c.exp };
  }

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
    if (payload.token_use !== undefined) throw new Error('not a session');
    return payload as Record<string, unknown>;
  }
}
