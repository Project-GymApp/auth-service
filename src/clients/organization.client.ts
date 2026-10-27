import { z } from 'zod';
import { DependencyUnavailable, type HttpClient } from './http';

/**
 * Organization C7, C7a and C18 (001 synchronous-apis.md).
 *
 * Issuance needs `status = ACTIVE` and `provisioningState = COMPLETE`
 * (FR-216); `usable` reports exactly that.
 */
const tenantStatus = z
  .object({ tenantId: z.string().uuid(), status: z.string(), provisioningState: z.string() })
  .passthrough();

const tenantIdentity = z.object({ tenantId: z.string().uuid(), name: z.string().min(1), slug: z.string() }).passthrough();

export interface TenantStatus {
  readonly tenantId: string;
  readonly status: string;
  readonly provisioningState: string;
  /** ACTIVE and COMPLETE - the only state in which a session may be issued. */
  readonly usable: boolean;
}

export interface TenantIdentity {
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
}

export class OrganizationClient {
  constructor(private readonly http: HttpClient) {}

  /** C7, at renewal. Unknown tenant is null. */
  async status(tenantId: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/${encodeURIComponent(tenantId)}/status`);
  }

  /** C7a, at sign-in, recovery and redemption. Unknown short code is null. Case-insensitive at the provider. */
  async bySlug(slug: string): Promise<TenantStatus | null> {
    return this.statusAt(`/internal/v1/tenants/by-slug/${encodeURIComponent(slug)}`);
  }

  /** C18. The gym's name for a message; Auth stores none (R-009). */
  async identity(tenantId: string): Promise<TenantIdentity | null> {
    const res = await this.http.request('GET', `/internal/v1/tenants/${encodeURIComponent(tenantId)}/identity`);
    if (res.status === 404) return null;
    const parsed = res.status === 200 ? tenantIdentity.safeParse(res.body) : undefined;
    if (!parsed?.success) throw new DependencyUnavailable('organization');
    const { name, slug } = parsed.data;
    return { tenantId: parsed.data.tenantId, name, slug };
  }

  private async statusAt(path: string): Promise<TenantStatus | null> {
    const res = await this.http.request('GET', path);
    if (res.status === 404) return null;
    const parsed = res.status === 200 ? tenantStatus.safeParse(res.body) : undefined;
    if (!parsed?.success) throw new DependencyUnavailable('organization');
    const { tenantId, status, provisioningState } = parsed.data;
    return { tenantId, status, provisioningState, usable: status === 'ACTIVE' && provisioningState === 'COMPLETE' };
  }
}
