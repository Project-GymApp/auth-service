import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type { ServiceToken } from './interfaces/service-token.interface';
import { ISSUER } from './session-token.service';
import type { SigningKeys } from './signing-keys.service';

export const SERVICE_TOKEN_TTL_SECONDS = 300;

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
