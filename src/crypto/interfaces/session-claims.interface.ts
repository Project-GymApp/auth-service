export interface SessionClaims {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}
