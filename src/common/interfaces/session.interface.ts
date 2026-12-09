export interface Session {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}
