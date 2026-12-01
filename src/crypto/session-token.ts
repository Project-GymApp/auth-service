import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTHeaderParameters } from 'jose';
import { z } from 'zod';
import type { SigningKeys } from './signing-keys';

/**
 * Access tokens (001 tokens.md, research R-005). RS256, claims exactly as
 * tokens.md fixes them, nothing more. The verifier pins RS256 and this issuer:
 * `alg: none`, HS256 keyed with the public key, or any other algorithm is
 * refused before a signature is looked at - the algorithm-confusion class of
 * defect is why this is jose and not hand-written.
 */
export const ISSUER = 'virtue-auth';
const ALG = 'RS256';

export interface SessionClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}

export interface VerifiedSession extends SessionClaims {
  readonly jti: string;
  readonly exp: number;
}

const claimsSchema = z.object({
  iss: z.literal(ISSUER),
  sub: z.string().uuid(),
  tenant: z.string().uuid(),
  staff: z.string().uuid(),
  perms: z.array(z.string()),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.string().min(1),
});

export class SessionTokens {
  constructor(
    private readonly keys: SigningKeys,
    private readonly ttlSeconds: number,
  ) {}

  async issue(claims: SessionClaims): Promise<string> {
    const { kid, privateKey } = this.keys.signer;
    return new SignJWT({ tenant: claims.tenantId, staff: claims.staffId, perms: [...claims.perms] })
      .setProtectedHeader({ alg: ALG, kid, typ: 'JWT' })
      .setIssuer(ISSUER)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime(`${this.ttlSeconds}s`)
      .setJti(randomUUID())
      .sign(privateKey);
  }

  /** Throws on anything but a valid, unexpired RS256 token from this issuer with exactly-shaped claims. */
  async verify(token: string): Promise<VerifiedSession> {
    const { payload } = await jwtVerify(
      token,
      (header: JWTHeaderParameters) => {
        const key = header.kid ? this.keys.publicKey(header.kid) : undefined;
        if (!key) throw new Error('unknown signing key');
        return key;
      },
      { algorithms: [ALG], issuer: ISSUER },
    );
    // A service token is never a session (FR-104). It lacks `tenant` anyway;
    // refusing on token_use too means that does not rest on an accident.
    if (payload.token_use !== undefined) throw new Error('not a session');
    const c = claimsSchema.parse(payload);
    return { tenantId: c.tenant, userId: c.sub, staffId: c.staff, perms: c.perms, jti: c.jti, exp: c.exp };
  }
}
