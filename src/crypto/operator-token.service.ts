import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { SignJWT, jwtVerify, type JWTHeaderParameters } from 'jose';
import type { OperatorClaims } from './interfaces/operator-claims.interface';
import type { ServiceToken } from './interfaces/service-token.interface';
import { ISSUER } from './session-token.service';
import type { SigningKeys } from './signing-keys.service';

/**
 * Access tokens of Virtue's operators (015 R-1103). Same keys and JWKS as every
 * token, and never interchangeable with one: `typ: op+jwt`, `token_use:
 * operator`, `aud: virtue-console`, and nothing a gym's session or a service
 * carries.
 *
 * 45 seconds plus the 10 of clock difference a verifier allows: an operator who
 * is deactivated is out everywhere within the minute, with no service asking
 * this one.
 */
export const OPERATOR_TOKEN_TTL_SECONDS = 45;
const AUDIENCE = 'virtue-console';
const TYPE = 'op+jwt';
const CLOCK_TOLERANCE_SECONDS = 10;
const FOREIGN_CLAIMS = ['tenant', 'staff', 'client', 'perms', 'scope'];

export class OperatorTokens {
  constructor(private readonly keys: SigningKeys) {}

  /** Never outlives the session. */
  async issue(claims: OperatorClaims, sessionEndsAt: Date): Promise<ServiceToken> {
    const { kid, privateKey } = this.keys.signer;
    const now = Math.floor(Date.now() / 1000);
    const expires = Math.min(now + OPERATOR_TOKEN_TTL_SECONDS, Math.floor(sessionEndsAt.getTime() / 1000));
    const token = await new SignJWT({ sid: claims.sessionId, token_use: 'operator' })
      .setProtectedHeader({ alg: 'RS256', kid, typ: TYPE })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(claims.operatorId)
      .setIssuedAt(now)
      .setExpirationTime(expires)
      .setJti(randomUUID())
      .sign(privateKey);
    return { token, expiresIn: expires - now };
  }

  /** Throws on anything but a valid operator token of this issuer. */
  async verify(token: string): Promise<OperatorClaims> {
    const { payload } = await jwtVerify(
      token,
      (header: JWTHeaderParameters) => {
        const key = header.kid ? this.keys.publicKey(header.kid) : undefined;
        if (!key) throw new Error('unknown signing key');
        return key;
      },
      { algorithms: ['RS256'], issuer: ISSUER, audience: AUDIENCE, typ: TYPE, clockTolerance: CLOCK_TOLERANCE_SECONDS, requiredClaims: ['exp', 'sub', 'sid'] },
    );
    const valid = payload.token_use === 'operator' && isUUID(payload.sub, 'loose') && isUUID(payload.sid, 'loose') && !FOREIGN_CLAIMS.some((claim) => claim in payload);
    if (!valid) throw new Error('not an operator token');
    return { operatorId: payload.sub!, sessionId: payload.sid as string };
  }
}
