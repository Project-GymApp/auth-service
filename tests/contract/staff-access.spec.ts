import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * Giving an employee access - POST /api/v1/staff/{staffId}/access against openapi/auth.yaml,
 * and the access state C12 reports (012 Q1).
 */
const PATH = '/api/v1/staff/{staffId}/access';
const VIEW = '/api/v1/staff/{staffId}/authorization';

describe('contract: giving an employee access', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };
  let owner: string;

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
    owner = (await svc.session(gym, gym.secret)).accessToken;
  });

  afterAll(() => svc.close());

  const give = (staffId: string, email: string, token = owner) =>
    svc.authed(token, `/api/v1/staff/${staffId}/access`, { method: 'POST', body: { email, displayName: 'Ana Ruiz' } });
  const accessOf = async (staffId: string) => {
    const res = await svc.authed(owner, `/api/v1/staff/${staffId}/authorization`);
    return ((await expectConforms(res, 'get', VIEW)) as { access: string }).access;
  };
  const activations = async () =>
    (await svc.pendingDeliveries(gym.tenant.tenantId)).filter((d) => d.type === 'ACTIVATION');
  const redeem = (capability: string, email: string) =>
    svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, capability, email, secret: `correct horse ${randomUUID()}` },
    });

  it('creates a credential with no secret, emails an activation link, and C12 reports PENDING then ACTIVE', async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    await svc.authed(owner, `/api/v1/staff/${staff.staffId}/permissions/clients.read`, { method: 'PUT' });
    expect(await accessOf(staff.staffId!)).toBe('NONE');
    const before = (await activations()).length;

    const res = await give(staff.staffId!, staff.email);
    expect(res.status).toBe(202);
    expect(await expectConforms(res, 'post', PATH)).toEqual({ access: 'PENDING' });

    const sent = (await activations()).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: staff.email, variables: { gymName: gym.tenant.name, gymSlug: gym.tenant.slug, staffDisplayName: 'Ana Ruiz' } });
    const { rows } = await svc.owner.query('SELECT password_hash FROM credentials WHERE staff_id = $1', [staff.staffId]);
    expect(rows).toEqual([{ password_hash: null }]);
    expect(await accessOf(staff.staffId!)).toBe('PENDING');
    const created = await svc.notices(gym.tenant.tenantId, 'auth.credential.created');
    expect(created.at(-1)).toMatchObject({ payload: { staffId: staff.staffId } });

    expect((await redeem(sent[0].capability!, staff.email)).status).toBe(204);
    expect(await accessOf(staff.staffId!)).toBe('ACTIVE');
  });

  it('a repeat sends a fresh link, supersedes the earlier one and keeps one credential', async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    expect((await give(staff.staffId!, staff.email)).status).toBe(202);
    const first = await svc.latestCapability(gym.tenant.tenantId);
    expect((await give(staff.staffId!, staff.email)).status).toBe(202);
    const second = await svc.latestCapability(gym.tenant.tenantId);

    expect(second).not.toBe(first);
    const { rows } = await svc.owner.query('SELECT count(*)::int AS n FROM credentials WHERE staff_id = $1', [staff.staffId]);
    expect(rows[0].n).toBe(1);
    expect((await redeem(first, staff.email)).status).toBe(401);
    expect((await redeem(second, staff.email)).status).toBe(204);
  });

  it('an employee who already chose a password is 409, and nothing is sent', async () => {
    const employee = await svc.employee(gym);
    const before = (await activations()).length;

    const res = await give(employee.owner.staffId!, employee.owner.email);
    expect(res.status).toBe(409);
    expect(((await expectConforms(res, 'post', PATH)) as { type: string }).type).toMatch(/access-already-active$/);
    expect(await activations()).toHaveLength(before);
  });

  it("an address that is not this employee's is 422, and nothing is created", async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    const someoneElse = svc.stubs.addStaff(gym.tenant.tenantId);

    for (const email of [someoneElse.email, 'nobody@example.test']) {
      const res = await give(staff.staffId!, email);
      expect(res.status).toBe(422);
      expect(((await expectConforms(res, 'post', PATH)) as { type: string }).type).toMatch(/email-not-staffs$/);
    }
    const { rows } = await svc.owner.query('SELECT count(*)::int AS n FROM credentials WHERE staff_id = $1', [staff.staffId]);
    expect(rows[0].n).toBe(0);
  });

  it("another gym's, an unknown, an inactive employee and a malformed id are one 404", async () => {
    const other = svc.gym();
    const elsewhere = svc.stubs.addStaff(other.tenant.tenantId);
    const inactive = svc.stubs.addStaff(gym.tenant.tenantId, { active: false, staffStatus: 'INACTIVE' });

    const bodies: string[] = [];
    for (const [id, email] of [
      [elsewhere.staffId!, elsewhere.email],
      [randomUUID(), 'x@example.test'],
      [inactive.staffId!, inactive.email],
      ['not-an-id', 'x@example.test'],
    ]) {
      const res = await give(id, email);
      expect(res.status).toBe(404);
      const body = (await expectConforms(res, 'post', PATH)) as Record<string, unknown>;
      delete body.correlationId;
      delete body.instance;
      bodies.push(JSON.stringify(body));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('401 without a session, 403 without staff_authorization.write', async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    const path = `/api/v1/staff/${staff.staffId}/access`;
    expect((await svc.api(path, { method: 'POST', body: { email: staff.email, displayName: 'Ana' } })).status).toBe(401);
    const res = await give(staff.staffId!, staff.email, await svc.token(gym, ['staff_authorization.read']));
    expect(res.status).toBe(403);
    await expectConforms(res, 'post', PATH);
  });

  it('503 when People is unreachable, and nothing is created', async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    svc.stubs.mode.people = 'refuse';
    try {
      const res = await give(staff.staffId!, staff.email);
      expect(res.status).toBe(503);
      await expectConforms(res, 'post', PATH);
    } finally {
      svc.stubs.mode.people = 'answer';
    }
    const { rows } = await svc.owner.query('SELECT count(*)::int AS n FROM credentials WHERE staff_id = $1', [staff.staffId]);
    expect(rows[0].n).toBe(0);
  });
});
