import type { ClientClaims, StaffClaims } from './session-claims.interface';

export interface VerifiedSession extends StaffClaims {
  readonly jti: string;
  readonly exp: number;
}

export interface VerifiedClientSession extends ClientClaims {
  readonly jti: string;
  readonly exp: number;
}
