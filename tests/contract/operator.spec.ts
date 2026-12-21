import { randomUUID } from 'node:crypto';
import { RunningService } from '../support/service';
import { expectConforms } from '../support/openapi';
import { activeOperator, bearer, callConsole, codeOf, enter, freshCode, invited, lastLink } from '../support/operators';
import { AccessService } from '../../src/operators/access.service';

/**
 * PUT /operator/v1/tenants/{tenantId}/owner against openapi/auth.yaml.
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

/** The console's routes against the same document (015 contracts/operator-identity-api.md). */
describe('contract: the console\'s entrance', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  const conforms = async (path: string, status: number, init: Parameters<typeof callConsole>[2] = {}) => {
    const res = await callConsole(svc, path, init);
    expect({ path, status: res.status }).toEqual({ path, status });
    return expectConforms(res, init.body === undefined ? 'get' : 'post', `/operator/v1${path}`);
  };

  it('every documented answer, as it is documented', async () => {
    const waiting = await invited(svc);
    await conforms('/access/enrolment', 200, { body: { link: waiting.link } });
    await conforms('/access/enrolment', 410, { body: { link: 'never-issued' } });
    await conforms('/access/enrolment', 400, { body: {} });
    await conforms('/access', 422, { body: { link: waiting.link, password: 'short', code: codeOf(waiting.key) } });
    await conforms('/access', 422, { body: { link: waiting.link, password: waiting.password, code: codeOf(waiting.key, 0) } });
    await conforms('/access', 200, { body: { link: waiting.link, password: waiting.password, code: codeOf(waiting.key) } });
    await conforms('/access', 410, { body: { link: waiting.link, password: waiting.password, code: codeOf(waiting.key) } });

    const o = await activeOperator(svc);
    await conforms('/session', 401, { body: { email: o.email, password: 'wrong', code: '000000' } });
    await conforms('/session', 400, { body: { email: o.email, password: 'wrong', code: '12345' } });
    await conforms('/session', 200, { body: { email: o.email, password: o.password, code: await freshCode(svc, o) } });
    const s = await enter(svc, o);
    await conforms('/session/renew', 200, { body: { sessionToken: s.sessionToken } });
    await conforms('/session/renew', 401, { body: { sessionToken: 'never-issued' } });
    await conforms('/me', 200, { headers: bearer(s) });
    await conforms('/me', 401);
    await conforms('/me/password', 401, { headers: bearer(s), body: { currentPassword: 'wrong', newPassword: 'a changed password' } });
    await conforms('/me/password', 422, { headers: bearer(s), body: { currentPassword: o.password, newPassword: 'short' } });
    await conforms('/me/password', 204, { headers: bearer(s), body: { currentPassword: o.password, newPassword: 'a changed password' } });
    await conforms('/session/end', 204, { body: { sessionToken: s.sessionToken } });

    await conforms('/recovery', 202, { body: { email: o.email } });
    await svc.l.operator.get(AccessService).drained();
    const link = await lastLink(svc, o.email);
    await conforms('/recovery/redeem', 422, { body: { link, password: 'short' } });
    await conforms('/recovery/redeem', 204, { body: { link, password: 'a recovered password' } });
    await conforms('/recovery/redeem', 410, { body: { link, password: 'a recovered password' } });
    for (let i = 0; i < 30; i++) await callConsole(svc, '/access/enrolment', { body: { link: 'x' }, from: '192.0.2.70' });
    await conforms('/access/enrolment', 429, { body: { link: 'x' }, from: '192.0.2.70' });
  });

  it('is on the operator port and no other', async () => {
    for (const path of ['/session', '/session/renew', '/access', '/recovery']) {
      expect((await svc.api(`/operator/v1${path}`, { method: 'POST', body: {} })).status).toBe(404);
    }
    expect((await svc.api('/operator/v1/me')).status).toBe(404);
  });

  it('"me" refuses a gym\'s staff, the static credential, and an operator\'s token beside it; and provisioning refuses an operator', async () => {
    const o = await activeOperator(svc);
    const s = await enter(svc, o);
    const gym = svc.gym();
    const staff = await svc.token(gym, ['clients.view']);
    expect((await callConsole(svc, '/me', { headers: bearer({ accessToken: staff }) })).status).toBe(401);
    expect((await svc.operator('/operator/v1/me')).status).toBe(401);
    expect((await svc.operator('/operator/v1/me', { headers: bearer(s) })).status).toBe(401);
    const owner = await callConsole(svc, `/tenants/${gym.tenant.tenantId}/owner`, {
      method: 'PUT',
      headers: bearer(s),
      body: { staffId: gym.owner.staffId, email: gym.owner.email, displayName: 'Ana' },
    });
    expect(owner.status).toBe(401);
  });
});
