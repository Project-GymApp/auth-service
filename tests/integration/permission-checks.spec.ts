import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';

/**
 * Each operation is refused with 403 to a session lacking its code - even one
 * holding every other code - and admitted to a session holding only that
 * code. No session at all is 401.
 */
interface Op {
  readonly name: string;
  readonly code: string | null; // null: any session
  readonly request: (ids: { roleId: string; staffId: string; email: string; clientId: string }) => { method: string; path: string; body?: unknown };
}

const OPS: Op[] = [
  { name: 'read the catalog', code: null, request: () => ({ method: 'GET', path: '/api/v1/permissions' }) },
  { name: 'list roles', code: 'roles.read', request: () => ({ method: 'GET', path: '/api/v1/roles' }) },
  { name: 'read a role', code: 'roles.read', request: ({ roleId }) => ({ method: 'GET', path: `/api/v1/roles/${roleId}` }) },
  {
    name: 'create a role',
    code: 'roles.write',
    request: () => ({ method: 'POST', path: '/api/v1/roles', body: { name: `r ${randomUUID()}`, permissions: [] } }),
  },
  {
    name: 'rename a role',
    code: 'roles.write',
    request: ({ roleId }) => ({ method: 'PATCH', path: `/api/v1/roles/${roleId}`, body: { description: 'x' } }),
  },
  {
    name: 'recompose a role',
    code: 'roles.write',
    request: ({ roleId }) => ({ method: 'PUT', path: `/api/v1/roles/${roleId}/permissions`, body: { permissions: ['clients.read'] } }),
  },
  { name: 'deactivate a role', code: 'roles.write', request: ({ roleId }) => ({ method: 'POST', path: `/api/v1/roles/${roleId}/deactivate` }) },
  { name: 'reactivate a role', code: 'roles.write', request: ({ roleId }) => ({ method: 'POST', path: `/api/v1/roles/${roleId}/reactivate` }) },
  {
    name: "read an employee's authorization",
    code: 'staff_authorization.read',
    request: ({ staffId }) => ({ method: 'GET', path: `/api/v1/staff/${staffId}/authorization` }),
  },
  {
    name: 'give an employee access',
    code: 'staff_authorization.write',
    request: ({ staffId, email }) => ({ method: 'POST', path: `/api/v1/staff/${staffId}/access`, body: { email, displayName: 'Ana' } }),
  },
  { name: "read a client's portal access", code: 'clients.read', request: ({ clientId }) => ({ method: 'GET', path: `/api/v1/clients/${clientId}/portal-access` }) },
  { name: 'give a client portal access', code: 'client_access.write', request: ({ clientId }) => ({ method: 'POST', path: `/api/v1/clients/${clientId}/portal-access` }) },
  { name: "withdraw a client's portal access", code: 'client_access.write', request: ({ clientId }) => ({ method: 'DELETE', path: `/api/v1/clients/${clientId}/portal-access` }) },
  {
    name: 'assign a role',
    code: 'staff_authorization.write',
    request: ({ roleId, staffId }) => ({ method: 'PUT', path: `/api/v1/staff/${staffId}/roles/${roleId}` }),
  },
  {
    name: 'remove a role',
    code: 'staff_authorization.write',
    request: ({ roleId, staffId }) => ({ method: 'DELETE', path: `/api/v1/staff/${staffId}/roles/${roleId}` }),
  },
  {
    name: 'grant a permission',
    code: 'staff_authorization.write',
    request: ({ staffId }) => ({ method: 'PUT', path: `/api/v1/staff/${staffId}/permissions/clients.read` }),
  },
  {
    name: 'remove a permission',
    code: 'staff_authorization.write',
    request: ({ staffId }) => ({ method: 'DELETE', path: `/api/v1/staff/${staffId}/permissions/clients.read` }),
  },
];

describe('permission checks', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };
  let ids: { roleId: string; staffId: string; email: string; clientId: string };
  let all: readonly string[];

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
    all = await svc.w.catalog.all();
    const owner = (await svc.session(gym, gym.secret)).accessToken;
    const created = await svc.authed(owner, '/api/v1/roles', { method: 'POST', body: { name: 'Checked', permissions: [] } });
    const staff = svc.stubs.addStaff(gym.tenant.tenantId);
    const client = svc.stubs.addClient(gym.tenant.tenantId);
    ids = { roleId: ((await created.json()) as { roleId: string }).roleId, staffId: staff.staffId!, email: staff.email, clientId: client.clientId! };
    // Known to this gym, so the authorization view has someone to show.
    await svc.authed(owner, `/api/v1/staff/${ids.staffId}/roles/${ids.roleId}`, { method: 'PUT' });
  });

  afterAll(() => svc.close());

  it('the table covers every administration route the application serves', async () => {
    const { servedRoutes } = await import('../support/routes');
    const { API_CONTROLLERS } = await import('../../src/app');
    const admin = servedRoutes(API_CONTROLLERS).filter(
      (r) => r.includes('/api/v1/') && !r.includes('/api/v1/auth/') && !r.includes('/api/v1/me/'),
    );
    expect(admin).toHaveLength(OPS.length);
  });

  it.each(OPS.map((op) => [op.name, op] as const))('%s', async (_name, op) => {
    const { method, path, body } = op.request(ids);
    const send = async (perms: readonly string[] | null) =>
      (perms === null ? svc.api(path, { method, body }) : svc.authed(await svc.token(gym, perms), path, { method, body })).then((r) => r.status);

    expect(await send(null)).toBe(401);
    if (op.code) {
      expect(await send(all.filter((c) => c !== op.code))).toBe(403);
      const admitted = await send([op.code]);
      expect(admitted).toBeGreaterThanOrEqual(200);
      expect(admitted).toBeLessThan(300);
    } else {
      expect(await send([])).toBe(200);
    }
  });
});
