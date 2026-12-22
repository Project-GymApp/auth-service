import { TenantIdentityDto } from './dto/tenant-identity.dto';
import { TenantStatusDto } from './dto/tenant-status.dto';
import type { HttpClient } from './http';
import type { TenantIdentity } from './interfaces/tenant-identity.interface';
import type { TenantStatus } from './interfaces/tenant-status.interface';

export class OrganizationClient {
  constructor(private readonly http: HttpClient) {}

  async status(tenantId: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/${encodeURIComponent(tenantId)}/status`);
  }

  async bySlug(slug: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/by-slug/${encodeURIComponent(slug)}`);
  }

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
