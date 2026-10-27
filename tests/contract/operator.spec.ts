import { randomUUID } from 'node:crypto';
import { RunningService } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * PUT /operator/v1/tenants/{tenantId}/owner against openapi/auth.yaml
 * (FR-058-FR-061, SC-026).
 */
const PATH = '/operator/v1/tenants/{tenantId}/owner';

describe('contract: provisioning step 4', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  it('200 with credential, role and activation expiry - and no address', async () => {
    const gym = svc.gym();
    const res = await svc.provisionOwner(gym);
    expect(res.status).toBe(200);
    const body = (await expectConforms(res, 'put', PATH)) as Record<string, string>;
    expect(body.credentialId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.roleId).toMatch(/^[0-9a-f-]{36}$/);
    const hours = (Date.parse(body.activationExpiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(71.9);
    expect(hours).toBeLessThanOrEqual(72);
    expect(JSON.stringify(body)).not.toContain(gym.owner.email);
  });

  it.each([
    ['unknown', (svc: RunningService) => ({ ...svc.gym(), staffId: randomUUID() })],
    ['inactive', (svc: RunningService) => {
      const g = svc.gym();
      g.owner.active = false;
      return { ...g, staffId: g.owner.staffId! };
    }],
    ["another gym's", (svc: RunningService) => {
      const g = svc.gym();
      const other = svc.gym();
      return { ...g, staffId: other.owner.staffId! };
    }],
  ])('404 for a staff member who is %s', async (_case, make) => {
    const g = make(svc);
    const res = await svc.operator(`/operator/v1/tenants/${g.tenant.tenantId}/owner`, {
      method: 'PUT',
      body: { staffId: g.staffId, email: g.owner.email, displayName: 'Ana' },
    });
    expect(res.status).toBe(404);
    await expectConforms(res, 'put', PATH);
  });

  it('404 for a tenant id that is not one', async () => {
    const res = await svc.operator('/operator/v1/tenants/not-a-uuid/owner', {
      method: 'PUT',
      body: { staffId: randomUUID(), email: 'a@example.test', displayName: 'Ana' },
    });
    expect(res.status).toBe(404);
  });

  it.each([
    ['People refuses', 'people', 'refuse'],
    ['People hangs', 'people', 'hang'],
    ['Organization refuses', 'organization', 'refuse'],
  ] as const)('503 when %s - and nothing is created', async (_case, service, mode) => {
    const gym = svc.gym();
    svc.stubs.mode[service] = mode;
    const res = await svc.provisionOwner(gym);
    expect(res.status).toBe(503);
    await expectConforms(res, 'put', PATH);
    const { rows } = await svc.owner.query('SELECT count(*)::int AS n FROM delivery_outbox WHERE tenant_id = $1', [
      gym.tenant.tenantId,
    ]);
    expect(rows[0].n).toBe(0);
  });

  it('400 for a malformed body, naming fields and not values', async () => {
    const gym = svc.gym();
    const res = await svc.operator(`/operator/v1/tenants/${gym.tenant.tenantId}/owner`, {
      method: 'PUT',
      body: { staffId: 'nope', email: gym.owner.email, password: 'supplied-by-operator' },
    });
    expect(res.status).toBe(400);
    const body = JSON.stringify(await expectConforms(res, 'put', PATH));
    expect(body).not.toContain('supplied-by-operator');
    expect(body).not.toContain(gym.owner.email);
  });

  describe('401', () => {
    it('without the operator credential, or with a wrong one', async () => {
      const gym = svc.gym();
      const path = `/operator/v1/tenants/${gym.tenant.tenantId}/owner`;
      const body = { staffId: gym.owner.staffId, email: gym.owner.email, displayName: 'Ana' };
      for (const headers of [{ 'x-operator-credential': '' }, { 'x-operator-credential': 'wrong-credential-wrong-credential' }]) {
        const res = await svc.operator(path, { method: 'PUT', body, headers });
        expect(res.status).toBe(401);
        await expectConforms(res, 'put', PATH);
      }
    });

    it('with a staff session - even an owner holding every permission, alongside the credential (SC-026)', async () => {
      const gym = svc.gym();
      const owner = await svc.w.tokens.issue({
        tenantId: gym.tenant.tenantId,
        userId: gym.owner.userId,
        staffId: gym.owner.staffId!,
        perms: await svc.w.catalog.all(),
      });
      const res = await svc.provisionOwnerWith(gym, { authorization: `Bearer ${owner}` });
      expect(res.status).toBe(401);
      const { rows } = await svc.owner.query('SELECT count(*)::int AS n FROM delivery_outbox WHERE tenant_id = $1', [
        gym.tenant.tenantId,
      ]);
      expect(rows[0].n).toBe(0);
    });

    it('is not reachable on the application port at all', async () => {
      const gym = svc.gym();
      const res = await svc.api(`/operator/v1/tenants/${gym.tenant.tenantId}/owner`, {
        method: 'PUT',
        headers: { 'x-operator-credential': 'operator-credential-for-tests-0123456789' },
        body: { staffId: gym.owner.staffId, email: gym.owner.email, displayName: 'Ana' },
      });
      expect(res.status).toBe(404);
    });
  });
});
