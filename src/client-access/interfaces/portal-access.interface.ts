export interface PortalAccess {
  readonly state: 'NONE' | 'PENDING' | 'ACTIVE';
  readonly since: Date | null;
  readonly lastSignInAt: Date | null;
}
