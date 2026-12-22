export interface StaffClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}

export interface ClientClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly clientId: string;
}

export type SessionClaims = StaffClaims | ClientClaims;
