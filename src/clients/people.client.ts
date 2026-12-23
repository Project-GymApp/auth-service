import type { Capability } from '../common/sensitive/capability';
import type { EmailAddress } from '../common/sensitive/email-address';
import { ClientEmailDto } from './dto/client-email.dto';
import { LoginIdentityDto } from './dto/login-identity.dto';
import { ConfirmedRegistrationDto } from './dto/confirmed-registration.dto';
import { OpenedRegistrationDto } from './dto/opened-registration.dto';
import { StaffActiveDto } from './dto/staff-active.dto';
import { DependencyUnavailable } from './errors/dependency-unavailable';
import type { HttpClient } from './http';
import type { ClientEmail } from './interfaces/client-email.interface';
import type { HttpResponse } from './interfaces/http-response.interface';
import type { ConfirmedRegistration, OpenedRegistration } from './interfaces/registration.interface';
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

  async registration(tenantId: string, link: Capability): Promise<OpenedRegistration | null> {
    const res = await this.registrationCall('resolve', tenantId, link);
    return res.status === 404 ? null : this.http.readOk(res, OpenedRegistrationDto);
  }

  async confirmRegistration(tenantId: string, link: Capability): Promise<ConfirmedRegistration | null> {
    const res = await this.registrationCall('confirm', tenantId, link);
    return res.status === 404 ? null : this.http.readOk(res, ConfirmedRegistrationDto);
  }

  private registrationCall(act: 'resolve' | 'confirm', tenantId: string, link: Capability): Promise<HttpResponse> {
    return this.http.request('POST', `/internal/v1/registrations/${act}`, {
      headers: { 'X-Virtue-Tenant-Id': tenantId },
      body: JSON.stringify({ link: link.reveal() }),
    });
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
