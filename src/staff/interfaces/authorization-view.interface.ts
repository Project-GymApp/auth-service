export interface AuthorizationView {
  readonly staffId: string;
  /** NONE: no credential. PENDING: no password chosen yet. ACTIVE: password chosen. */
  readonly access: 'NONE' | 'PENDING' | 'ACTIVE';
  readonly fromRoles: Array<{ roleId: string; roleName: string; protected: boolean; permissions: string[] }>;
  readonly direct: string[];
  readonly effective: string[];
}
