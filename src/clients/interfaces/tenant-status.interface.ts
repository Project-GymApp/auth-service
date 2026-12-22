export interface TenantStatus {
  readonly tenantId: string;
  readonly status: string;
  readonly provisioningState: string;
  readonly usable: boolean;
}
