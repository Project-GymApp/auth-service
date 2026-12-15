/** A client's portal access as staff see it (013 contracts/staff-access.md). */
export interface PortalAccess {
  readonly state: 'NONE' | 'PENDING' | 'ACTIVE';
  readonly since: Date | null;
  readonly lastSignInAt: Date | null;
}
