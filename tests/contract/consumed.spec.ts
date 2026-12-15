import { randomUUID } from 'node:crypto';
import { HttpService } from '@nestjs/axios';
import { HttpClient } from '../../src/clients/http';
import { DependencyUnavailable } from '../../src/clients/errors/dependency-unavailable';
import { OrganizationClient } from '../../src/clients/organization.client';
import { PeopleClient } from '../../src/clients/people.client';
import { EmailAddress } from '../../src/common/sensitive/email-address';
import { Stubs } from '../support/stubs';

/**
 * Consumer side of resolve-login, staff-active, tenant status (by id and by
 * short code) and tenant identity, pinned to their published versions: what
 * Auth sends - path, method, the
 * tenant where the contract puts it - and what it accepts back. A provider
 * change that breaks either fails here before it fails in production.
 */
describe('contract: consumed calls', () => {
  let stubs: Stubs;
  let people: PeopleClient;
  let org: OrganizationClient;

  beforeAll(async () => {
    stubs = await Stubs.start();
    people = new PeopleClient(new HttpClient('people', new HttpService(), stubs.peopleUrl, 300));
    org = new OrganizationClient(new HttpClient('organization', new HttpService(), stubs.organizationUrl, 300));
  });

  afterAll(() => stubs.stop());

  beforeEach(() => {
    stubs.requests.length = 0;
    stubs.mode.people = 'answer';
    stubs.mode.organization = 'answer';
  });

  const last = () => stubs.requests[stubs.requests.length - 1];

  describe('People C1 - resolve login identity', () => {
    it('POSTs { tenantId, email } to /internal/v1/people/resolve-login with a traceparent', async () => {
      const t = stubs.addTenant();
      const p = stubs.addStaff(t.tenantId);
      await expect(people.resolveLogin(t.tenantId, new EmailAddress(p.email))).resolves.toEqual({
        found: true,
        userId: p.userId,
        staffId: p.staffId,
        staffStatus: 'ACTIVE',
        clientId: null,
        clientStatus: null,
      });
      expect(last()).toMatchObject({ method: 'POST', path: '/internal/v1/people/resolve-login' });
      expect(JSON.parse(last().body)).toEqual({ tenantId: t.tenantId, email: p.email });
      expect(last().headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    });

    it('accepts found:false, and a person with no staff profile', async () => {
      const t = stubs.addTenant();
      const client = stubs.addStaff(t.tenantId, { staffId: null, staffStatus: null });
      await expect(people.resolveLogin(t.tenantId, new EmailAddress('nobody@example.test'))).resolves.toEqual({ found: false });
      await expect(people.resolveLogin(t.tenantId, new EmailAddress(client.email))).resolves.toMatchObject({
        found: true,
        staffId: null,
      });
    });
  });

  describe('People C4 - staff active', () => {
    it('GETs /internal/v1/staff/{id}/active with X-Virtue-Tenant-Id', async () => {
      const t = stubs.addTenant();
      const p = stubs.addStaff(t.tenantId, { active: false });
      await expect(people.staffActive(t.tenantId, p.staffId!)).resolves.toEqual({
        found: true,
        userId: p.userId,
        active: false,
      });
      expect(last()).toMatchObject({ method: 'GET', path: `/internal/v1/staff/${p.staffId}/active` });
      expect(last().headers['x-virtue-tenant-id']).toBe(t.tenantId);
    });

    it("treats 404 - unknown or another tenant's - as not found", async () => {
      const t = stubs.addTenant();
      const p = stubs.addStaff(t.tenantId);
      await expect(people.staffActive(randomUUID(), p.staffId!)).resolves.toEqual({ found: false });
    });
  });

  describe('Organization C7, C7a, C18', () => {
    it('C7a resolves a short code, case-insensitively, to status and provisioning state', async () => {
      const t = stubs.addTenant({ slug: 'gimnasio-norte-x' });
      await expect(org.bySlug('Gimnasio-Norte-X')).resolves.toEqual({
        tenantId: t.tenantId,
        status: 'ACTIVE',
        provisioningState: 'COMPLETE',
        usable: true,
      });
      expect(last().path).toBe('/internal/v1/tenants/by-slug/Gimnasio-Norte-X');
      await expect(org.bySlug('no-such-gym')).resolves.toBeNull();
    });

    it('C7 reports a suspended or incomplete tenant as not usable', async () => {
      const s = stubs.addTenant({ status: 'SUSPENDED' });
      const p = stubs.addTenant({ provisioningState: 'OWNER_PENDING' });
      await expect(org.status(s.tenantId)).resolves.toMatchObject({ usable: false });
      await expect(org.status(p.tenantId)).resolves.toMatchObject({ usable: false });
      expect(last().path).toBe(`/internal/v1/tenants/${p.tenantId}/status`);
    });

    it('C18 returns the gym name and slug', async () => {
      const t = stubs.addTenant({ name: 'Gimnasio Sur' });
      await expect(org.identity(t.tenantId)).resolves.toEqual({ tenantId: t.tenantId, name: 'Gimnasio Sur', slug: t.slug });
      expect(last().path).toBe(`/internal/v1/tenants/${t.tenantId}/identity`);
      await expect(org.identity(randomUUID())).resolves.toBeNull();
    });
  });

  describe('failure: no retry, no proceeding (FR-071, R-016)', () => {
    it.each(['refuse', 'hang'] as const)('a provider that %ss is DependencyUnavailable after one attempt', async (mode) => {
      const t = stubs.addTenant();
      stubs.mode.organization = mode;
      stubs.mode.people = mode;
      await expect(org.bySlug(t.slug)).rejects.toBeInstanceOf(DependencyUnavailable);
      await expect(people.resolveLogin(t.tenantId, new EmailAddress('x@example.test'))).rejects.toBeInstanceOf(
        DependencyUnavailable,
      );
      expect(stubs.requests).toHaveLength(2);
    });

    it('a response of the wrong shape is no answer, not a guess', async () => {
      const t = stubs.addTenant();
      stubs.override = () => [200, { found: true, userId: 'not-a-uuid' }];
      try {
        await expect(people.resolveLogin(t.tenantId, new EmailAddress('x@example.test'))).rejects.toBeInstanceOf(
          DependencyUnavailable,
        );
        await expect(org.bySlug(t.slug)).rejects.toBeInstanceOf(DependencyUnavailable);
      } finally {
        stubs.override = undefined;
      }
    });
  });
});
