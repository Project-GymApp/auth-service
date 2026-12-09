export interface TenantStatus {
  readonly tenantId: string;
  readonly status: string;
  readonly provisioningState: string;
  /** ACTIVE and COMPLETE - the only state in which a session may be issued. */
  readonly usable: boolean;
}
