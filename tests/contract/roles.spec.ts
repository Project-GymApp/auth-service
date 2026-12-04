import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * Tenant-facing administration against openapi/auth.yaml (contracts/README.md,
 * *Tenant-facing administration* and its refusals table).
 */
describe('contract: roles, assignments and the catalog', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };
  let owner: string;

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
    owner = (await svc.session(gym, gym.secret)).accessToken;
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
  });

  const call = (method: string, path: string, body?: unknown) => svc.authed(owner, path, { method, body });
  const role = async (name = `Rol ${randomUUID().slice(0, 8)}`, permissions = ['clients.read']) => {
    const res = await call('POST', '/api/v1/roles', { name, permissions });
    expect(res.status).toBe(201);
    return (await res.json()) as { roleId: string; name: string };
  };

  describe('GET /api/v1/permissions', () => {
    it('200: the whole catalog, to any session', async () => {
      const res = await svc.authed(await svc.token(gym, []), '/api/v1/permissions');
      expect(res.status).toBe(200);
      const body = (await expectConforms(res, 'get', '/api/v1/permissions')) as { items: Array<{ code: string }> };
      expect(body.items).toHaveLength(35); // 27 + Membership & Billing five (008) + activity.read (009) + subscription.read/manage (010)
    });

    it('401 without a session', async () => {
      const res = await svc.api('/api/v1/permissions');
      expect(res.status).toBe(401);
      await expectConforms(res, 'get', '/api/v1/permissions');
    });
  });

  describe('roles', () => {
    it('POST 201 with the Role shape; GET reads it back', async () => {
      const res = await call('POST', '/api/v1/roles', { name: 'Recepción', description: 'Front desk', permissions: ['clients.read', 'clients.create'] });
      expect(res.status).toBe(201);
      const created = (await expectConforms(res, 'post', '/api/v1/roles')) as Record<string, unknown>;
      expect(created).toMatchObject({ name: 'Recepción', description: 'Front desk', protected: false, status: 'ACTIVE', permissions: ['clients.create', 'clients.read'] });

      const read = await call('GET', `/api/v1/roles/${created.roleId}`);
      expect(read.status).toBe(200);
      expect(await expectConforms(read, 'get', '/api/v1/roles/{roleId}')).toEqual(created);
    });

    it('409 role_name_taken, case-insensitively', async () => {
      const { name } = await role();
      const res = await call('POST', '/api/v1/roles', { name: name.toUpperCase(), permissions: [] });
      expect(res.status).toBe(409);
      expect(await expectConforms(res, 'post', '/api/v1/roles')).toMatchObject({ type: 'https://virtue.app/errors/role-name-taken' });
    });

    it('422 unknown_permission', async () => {
      const res = await call('POST', '/api/v1/roles', { name: `x ${randomUUID()}`, permissions: ['clients.read', 'platform.admin'] });
      expect(res.status).toBe(422);
      expect(await expectConforms(res, 'post', '/api/v1/roles')).toMatchObject({ type: 'https://virtue.app/errors/unknown-permission' });
    });

    it('400 for a malformed body', async () => {
      const res = await call('POST', '/api/v1/roles', { name: '' });
      expect(res.status).toBe(400);
      await expectConforms(res, 'post', '/api/v1/roles');
    });

    it('GET lists with a cursor', async () => {
      for (let i = 0; i < 3; i++) await role();
      const first = await call('GET', '/api/v1/roles?limit=2');
      expect(first.status).toBe(200);
      const page = (await expectConforms(first, 'get', '/api/v1/roles')) as { items: Array<{ roleId: string }>; nextCursor: string };
      expect(page.items).toHaveLength(2);
      expect(page.nextCursor).toBeTruthy();
      const next = (await (await call('GET', `/api/v1/roles?limit=2&cursor=${page.nextCursor}`)).json()) as { items: Array<{ roleId: string }> };
      expect(next.items.map((r) => r.roleId)).not.toContain(page.items[0].roleId);
    });

    it.each([
      ['GET', ''],
      ['PATCH', ''],
      ['PUT', '/permissions'],
      ['POST', '/deactivate'],
      ['POST', '/reactivate'],
    ])('%s %s: 404 for an unknown role, and for an id that is not one', async (method, suffix) => {
      const body = method === 'PATCH' ? { name: 'x' } : method === 'PUT' ? { permissions: [] } : undefined;
      for (const id of [randomUUID(), 'not-an-id']) {
        expect((await call(method, `/api/v1/roles/${id}${suffix}`, body)).status).toBe(404);
      }
    });

    it('PATCH renames and describes; 409 on a taken name', async () => {
      const a = await role();
      const b = await role();
      const res = await call('PATCH', `/api/v1/roles/${a.roleId}`, { name: `Renamed ${randomUUID().slice(0, 6)}`, description: null });
      expect(res.status).toBe(200);
      await expectConforms(res, 'patch', '/api/v1/roles/{roleId}');
      expect((await call('PATCH', `/api/v1/roles/${a.roleId}`, { name: b.name })).status).toBe(409);
    });

    it('PUT permissions replaces the composition; 422 for an unknown code', async () => {
      const r = await role(undefined, ['clients.read', 'staff.read']);
      const res = await call('PUT', `/api/v1/roles/${r.roleId}/permissions`, { permissions: ['staff.read', 'branches.read'] });
      expect(res.status).toBe(200);
      const body = (await expectConforms(res, 'put', '/api/v1/roles/{roleId}/permissions')) as { permissions: string[] };
      expect(body.permissions).toEqual(['branches.read', 'staff.read']);
      expect((await call('PUT', `/api/v1/roles/${r.roleId}/permissions`, { permissions: ['nope.nope'] })).status).toBe(422);
    });

    it('deactivate and reactivate answer the role in its new status', async () => {
      const r = await role();
      const off = await call('POST', `/api/v1/roles/${r.roleId}/deactivate`);
      expect(off.status).toBe(200);
      expect(await expectConforms(off, 'post', '/api/v1/roles/{roleId}/deactivate')).toMatchObject({ status: 'INACTIVE' });
      const on = await call('POST', `/api/v1/roles/${r.roleId}/reactivate`);
      expect(on.status).toBe(200);
      expect(await expectConforms(on, 'post', '/api/v1/roles/{roleId}/reactivate')).toMatchObject({ status: 'ACTIVE' });
    });
  });

  describe('assignments and direct grants', () => {
    const ROLE = '/api/v1/staff/{staffId}/roles/{roleId}';
    const PERM = '/api/v1/staff/{staffId}/permissions/{code}';

    it('PUT and DELETE a role assignment: 204, idempotently', async () => {
      const r = await role();
      const staff = svc.stubs.addStaff(gym.tenant.tenantId);
      for (let i = 0; i < 2; i++) {
        const res = await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${r.roleId}`);
        expect(res.status).toBe(204);
        await expectConforms(res, 'put', ROLE);
      }
      for (let i = 0; i < 2; i++) {
        const res = await call('DELETE', `/api/v1/staff/${staff.staffId}/roles/${r.roleId}`);
        expect(res.status).toBe(204);
        await expectConforms(res, 'delete', ROLE);
      }
    });

    it.each([
      ['unknown', () => randomUUID()],
      ['inactive', (svc: RunningService, g: Gym) => svc.stubs.addStaff(g.tenant.tenantId, { active: false }).staffId!],
      ["another gym's", (svc: RunningService) => svc.stubs.addStaff(svc.gym().tenant.tenantId).staffId!],
    ])('404 for a staff member who is %s - one answer for all three', async (_case, staffOf) => {
      const r = await role();
      const staffId = staffOf(svc, gym);
      const assign = await call('PUT', `/api/v1/staff/${staffId}/roles/${r.roleId}`);
      expect(assign.status).toBe(404);
      await expectConforms(assign, 'put', ROLE);
      expect((await call('PUT', `/api/v1/staff/${staffId}/permissions/clients.read`)).status).toBe(404);
    });

    it('404 for an unknown role', async () => {
      const staff = svc.stubs.addStaff(gym.tenant.tenantId);
      expect((await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${randomUUID()}`)).status).toBe(404);
    });

    it('503 when People is unavailable, on assignment and on grant', async () => {
      const r = await role();
      const staff = svc.stubs.addStaff(gym.tenant.tenantId);
      svc.stubs.mode.people = 'refuse';
      const res = await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${r.roleId}`);
      expect(res.status).toBe(503);
      await expectConforms(res, 'put', ROLE);
      expect((await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/clients.read`)).status).toBe(503);
    });

    it('PUT and DELETE a direct grant: 204; 422 or 404 for a code not in the catalog', async () => {
      const staff = svc.stubs.addStaff(gym.tenant.tenantId);
      const put = await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/clients.create`);
      expect(put.status).toBe(204);
      await expectConforms(put, 'put', PERM);
      const del = await call('DELETE', `/api/v1/staff/${staff.staffId}/permissions/clients.create`);
      expect(del.status).toBe(204);
      await expectConforms(del, 'delete', PERM);

      const unknownPut = await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/platform.admin`);
      expect(unknownPut.status).toBe(422);
      await expectConforms(unknownPut, 'put', PERM);
      expect((await call('DELETE', `/api/v1/staff/${staff.staffId}/permissions/platform.admin`)).status).toBe(404);
    });
  });
});
