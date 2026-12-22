export interface AuthorizationView {
  readonly staffId: string;
  readonly access: 'NONE' | 'PENDING' | 'ACTIVE';
  readonly fromRoles: Array<{ roleId: string; roleName: string; protected: boolean; permissions: string[] }>;
  readonly direct: string[];
  readonly effective: string[];
}
