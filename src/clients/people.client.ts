import type { EmailAddress } from '../common/sensitive/email-address';
import { ClientEmailDto } from './dto/client-email.dto';
import { LoginIdentityDto } from './dto/login-identity.dto';
import { StaffActiveDto } from './dto/staff-active.dto';
import { DependencyUnavailable } from './errors/dependency-unavailable';
import type { HttpClient } from './http';
import type { ClientEmail } from './interfaces/client-email.interface';
import type { LoginIdentity } from './interfaces/login-identity.interface';
import type { StaffActive } from './interfaces/staff-active.interface';

export class PeopleClient {
  constructor(private readonly http: HttpClient) {}

  async resolveLogin(tenantId: string, email: EmailAddress): Promise<LoginIdentity> {
    const res = await this.http.request('POST', '/internal/v1/people/resolve-login', {
      body: JSON.stringify({ tenantId, email: email.reveal() }),
    });
    const p = this.http.readOk(res, LoginIdentityDto);
    return p.found
      ? {
          found: true,
          userId: p.userId!,
          staffId: p.staffId ?? null,
          staffStatus: p.staffStatus ?? null,
          clientId: p.clientId ?? null,
          clientStatus: p.clientStatus ?? null,
        }
      : { found: false };
  }

  async clientEmail(tenantId: string, clientId: string): Promise<ClientEmail> {
    const res = await this.http.request('GET', `/internal/v1/clients/${encodeURIComponent(clientId)}/email`, {
      headers: { 'X-Virtue-Tenant-Id': tenantId },
    });
    if (res.status === 404) return { found: false };
    const p = this.http.readOk(res, ClientEmailDto);
    if (p.clientId !== clientId) throw new DependencyUnavailable('people');
    return { found: true, userId: p.userId, email: p.email, displayName: p.displayName, status: p.status };
  }

  async setClientEmail(tenantId: string, clientId: string, email: EmailAddress): Promise<boolean> {
    const res = await this.http.request('PUT', `/internal/v1/clients/${encodeURIComponent(clientId)}/email`, {
      headers: { 'X-Virtue-Tenant-Id': tenantId },
      body: JSON.stringify({ email: email.reveal() }),
    });
    if (res.status === 204) return true;
    if (res.status === 409 || res.status === 404) return false;
    throw new DependencyUnavailable('people');
  }

  async staffActive(tenantId: string, staffId: string): Promise<StaffActive> {
    const res = await this.http.request('GET', `/internal/v1/staff/${encodeURIComponent(staffId)}/active`, {
      headers: { 'X-Virtue-Tenant-Id': tenantId },
    });
    if (res.status === 404) return { found: false };
    const p = this.http.readOk(res, StaffActiveDto);
    if (p.staffId !== staffId) throw new DependencyUnavailable('people');
    return { found: true, userId: p.userId, active: p.active };
  }
}
