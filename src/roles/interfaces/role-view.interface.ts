export interface RoleView {
  readonly roleId: string;
  readonly name: string;
  readonly description: string | null;
  readonly protected: boolean;
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly permissions: string[];
}
