/** A staff session's claims: the employee and their permissions. */
export interface StaffClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}

/** A client session's claims (013): the client, and no permission at all (001 FR-220a). */
export interface ClientClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly clientId: string;
}

export type SessionClaims = StaffClaims | ClientClaims;
