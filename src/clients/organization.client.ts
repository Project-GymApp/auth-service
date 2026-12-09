import { TenantIdentityDto } from './dto/tenant-identity.dto';
import { TenantStatusDto } from './dto/tenant-status.dto';
import type { HttpClient } from './http';
import type { TenantIdentity } from './interfaces/tenant-identity.interface';
import type { TenantStatus } from './interfaces/tenant-status.interface';

/**
 * Organization: tenant status, by id or by short code, and tenant identity.
 *
 * Issuance needs `status = ACTIVE` and `provisioningState = COMPLETE`; `usable` reports exactly that.
 */
export class OrganizationClient {
  constructor(private readonly http: HttpClient) {}

  /** Tenant status, at renewal. Unknown tenant is null. */
  async status(tenantId: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/${encodeURIComponent(tenantId)}/status`);
  }

  /** Tenant by short code, at sign-in, recovery and redemption. Unknown short code is null. Case-insensitive at the provider. */
  async bySlug(slug: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/by-slug/${encodeURIComponent(slug)}`);
  }

  /** Tenant identity: the gym's name for a message; Auth stores none. */
  async identity(tenantId: string): Promise<TenantIdentity | null> {
    const res = await this.http.request('GET', `/internal/v1/tenants/${encodeURIComponent(tenantId)}/identity`);
    if (res.status === 404) return null;
    const { tenantId: id, name, slug } = this.http.readOk(res, TenantIdentityDto);
    return { tenantId: id, name, slug };
  }

  private async statusAt(path: string): Promise<TenantStatus | null> {
    const res = await this.http.request('GET', path);
    if (res.status === 404) return null;
    const { tenantId, status, provisioningState } = this.http.readOk(res, TenantStatusDto);
    return { tenantId, status, provisioningState, usable: status === 'ACTIVE' && provisioningState === 'COMPLETE' };
  }
}
