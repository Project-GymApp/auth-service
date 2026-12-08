import type { SessionClaims } from './session-claims.interface';

export interface VerifiedSession extends SessionClaims {
  readonly jti: string;
  readonly exp: number;
}
