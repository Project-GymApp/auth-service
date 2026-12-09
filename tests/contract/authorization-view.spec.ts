import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';
import { doc } from '../support/routes';

/**
 * The authorization view - GET /api/v1/staff/{staffId}/authorization against openapi/auth.yaml.
 */
const PATH = '/api/v1/staff/{staffId}/authorization';

describe('contract: the authorization view', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };
  let owner: string;

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
    owner = (await svc.session(gym, gym.secret)).accessToken;
  });

  afterAll(() => svc.close());

  const call = (method: string, path: string, body?: unknown, token = owner) => svc.authed(token, path, { method, body });
  const createRole = async (name: string, permissions: string[]) =>
    ((await (await call('POST', '/api/v1/roles', { name: `${name} ${randomUUID().slice(0, 6)}`, permissions })).json()) as { roleId: string; name: string });

  it('AS-1: separates what each role grants from what was granted directly, and states the union', async () => {
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    const front = await createRole('Recepción', ['clients.read', 'clients.create']);
    const floor = await createRole('Sala', ['clients.read', 'staff.read']);
    const dormant = await createRole('Antiguo', ['branches.update']);
    for (const r of [front, floor, dormant]) await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${r.roleId}`);
    await call('POST', `/api/v1/roles/${dormant.roleId}/deactivate`);
    await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/branches.read`);
    await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/clients.read`);

    const res = await call('GET', `/api/v1/staff/${staff.staffId}/authorization`);
    expect(res.status).toBe(200);
    const view = (await expectConforms(res, 'get', PATH)) as {
      fromRoles: Array<{ roleId: string; roleName: string; protected: boolean; permissions: string[] }>;
      direct: string[];
      effective: string[];
    };
    expect(view.fromRoles.map((r) => r.roleId).sort()).toEqual([front.roleId, floor.roleId].sort()); // the inactive role grants nothing
    expect(view.fromRoles.find((r) => r.roleId === front.roleId)).toEqual({
      roleId: front.roleId,
      roleName: front.name,
      protected: false,
      permissions: ['clients.create', 'clients.read'],
    });
    expect(view.direct).toEqual(['branches.read', 'clients.read']);
    expect(view.effective).toEqual(['branches.read', 'clients.create', 'clients.read', 'staff.read']);
    // The union shown is the union of what is listed.
    expect([...new Set([...view.fromRoles.flatMap((r) => r.permissions), ...view.direct])].sort()).toEqual(view.effective);
  });

  it('marks the protected role and lists the whole catalog under it', async () => {
    const res = await call('GET', `/api/v1/staff/${gym.owner.staffId}/authorization`);
    const view = (await expectConforms(res, 'get', PATH)) as { fromRoles: Array<{ protected: boolean; permissions: string[] }>; effective: string[] };
    const all = [...(await svc.w.catalog.all())];
    expect(view.fromRoles).toEqual([expect.objectContaining({ protected: true, permissions: all })]);
    expect(view.effective).toEqual([...all].sort());
  });

  it("AS-3: another gym's employee, an unknown one and a malformed id are one 404", async () => {
    const other = await svc.activatedOwner();
    const otherOwner = (await svc.session(other, other.secret)).accessToken;
    // The other gym's employee holds things there.
    await call('PUT', `/api/v1/staff/${other.owner.staffId}/permissions/clients.read`, undefined, otherOwner);

    const bodies: string[] = [];
    for (const id of [other.owner.staffId!, randomUUID(), 'not-an-id']) {
      const res = await call('GET', `/api/v1/staff/${id}/authorization`);
      expect(res.status).toBe(404);
      const body = (await expectConforms(res, 'get', PATH)) as Record<string, unknown>;
      delete body.correlationId;
      delete body.instance;
      bodies.push(JSON.stringify(body));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('401 without a session, 403 without staff_authorization.read', async () => {
    const path = `/api/v1/staff/${gym.owner.staffId}/authorization`;
    expect((await svc.api(path)).status).toBe(401);
    const res = await svc.authed(await svc.token(gym, ['staff_authorization.write', 'roles.read']), path);
    expect(res.status).toBe(403);
    await expectConforms(res, 'get', PATH);
  });

  it('AS-2: the published contract says it is not for authorizing a request', () => {
    const op = ((doc.paths as Record<string, Record<string, { description?: string }>>)[PATH]).get;
    expect(op.description).toMatch(/never for authorizing a request/);
  });
});
