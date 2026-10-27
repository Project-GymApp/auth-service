import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { RunningService, type Gym } from '../support/service';
import { appUrl } from '../support/db';

/**
 * User Story 6 (FR-045-FR-052, SC-019, SC-022, research R-010).
 */
describe('roles and grants', () => {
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
  const createRole = async (permissions: string[], name = `Rol ${randomUUID().slice(0, 8)}`) =>
    ((await (await call('POST', '/api/v1/roles', { name, permissions })).json()) as { roleId: string; name: string });

  it('AS-1, AS-2: two roles and a direct grant arrive as their union in the next session', async () => {
    const r = await svc.employee(gym);
    const front = await createRole(['clients.read', 'clients.create']);
    const floor = await createRole(['clients.read', 'staff.read']);
    for (const role of [front, floor]) {
      expect((await call('PUT', `/api/v1/staff/${r.owner.staffId}/roles/${role.roleId}`)).status).toBe(204);
    }
    expect((await call('PUT', `/api/v1/staff/${r.owner.staffId}/permissions/branches.read`)).status).toBe(204);

    const { accessToken } = await svc.session(r, r.secret);
    expect((await svc.w.tokens.verify(accessToken)).perms).toEqual(['branches.read', 'clients.create', 'clients.read', 'staff.read']);
  });

  it('AS-3: a name taken in this gym is refused; the same name in another gym is not', async () => {
    const name = `Recepción ${randomUUID().slice(0, 6)}`;
    await createRole([], name);
    expect((await call('POST', '/api/v1/roles', { name, permissions: [] })).status).toBe(409);

    const other = await svc.activatedOwner();
    const otherOwner = (await svc.session(other, other.secret)).accessToken;
    expect((await call('POST', '/api/v1/roles', { name, permissions: [] }, otherOwner)).status).toBe(201);
  });

  it('AS-4, SC-022: no tenant operation alters the catalog, and the database would refuse one', async () => {
    const before = (await svc.owner.query('SELECT * FROM permissions ORDER BY code')).rows;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call(method, '/api/v1/permissions', { code: 'x.y' })).status).toBe(404);
      expect((await call(method, '/api/v1/permissions/clients.read', { name: 'x' })).status).toBe(404);
    }
    const app = new Client({ connectionString: appUrl() });
    await app.connect();
    try {
      for (const sql of [
        "INSERT INTO permissions (code, module, name, description) VALUES ('evil.write', 'evil', 'x', 'x')",
        "UPDATE permissions SET name = 'x'",
        'DELETE FROM permissions',
      ]) {
        await expect(app.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await app.end();
    }
    expect((await svc.owner.query('SELECT * FROM permissions ORDER BY code')).rows).toEqual(before);
  });

  it('AS-5: a job title never grants a permission', async () => {
    const r = await svc.employee(gym);
    const first = await svc.session(r, r.secret);
    // People reports a manager's title on every answer; nothing here reads it.
    svc.stubs.override = (service, path) =>
      service === 'people' && path.endsWith('/active')
        ? [200, { staffId: r.owner.staffId, userId: r.owner.userId, active: true, positionName: 'Gerente' }]
        : undefined;
    try {
      const renewed = (await (await svc.refresh(first.refreshToken)).json()) as { accessToken: string };
      expect((await svc.w.tokens.verify(renewed.accessToken)).perms).toEqual([]);
    } finally {
      svc.stubs.override = undefined;
    }
  });

  it('AS-6: a withdrawn role is deactivated, not deleted, and who held it is kept', async () => {
    const r = await svc.employee(gym);
    const role = await createRole(['tenant.read']);
    await call('PUT', `/api/v1/staff/${r.owner.staffId}/roles/${role.roleId}`);
    await call('POST', `/api/v1/roles/${role.roleId}/deactivate`);

    let session = await svc.session(r, r.secret);
    expect((await svc.w.tokens.verify(session.accessToken)).perms).toEqual([]);
    const held = await svc.owner.query('SELECT removed_at FROM staff_roles WHERE role_id = $1', [role.roleId]);
    expect(held.rows).toEqual([{ removed_at: null }]);

    await call('POST', `/api/v1/roles/${role.roleId}/reactivate`);
    session = await svc.session(r, r.secret);
    expect((await svc.w.tokens.verify(session.accessToken)).perms).toEqual(['tenant.read']);

    // Unassigning records when; the row stays.
    await call('DELETE', `/api/v1/staff/${r.owner.staffId}/roles/${role.roleId}`);
    const after = await svc.owner.query('SELECT removed_at FROM staff_roles WHERE role_id = $1', [role.roleId]);
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0].removed_at).not.toBeNull();
  });

  it('recomposition soft-removes, so what a role granted stays answerable', async () => {
    const role = await createRole(['clients.read', 'staff.read']);
    await call('PUT', `/api/v1/roles/${role.roleId}/permissions`, { permissions: ['staff.read'] });
    const rows = await svc.owner.query(
      `SELECT p.code, rp.removed_at IS NOT NULL AS removed FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = $1 ORDER BY p.code`,
      [role.roleId],
    );
    expect(rows.rows).toEqual([
      { code: 'clients.read', removed: true },
      { code: 'staff.read', removed: false },
    ]);
  });

  it('R-010: every role mutation and every effective grant change writes its notice; a repeat writes none', async () => {
    const t = gym.tenant.tenantId;
    const role = await createRole(['clients.read']);
    await call('PATCH', `/api/v1/roles/${role.roleId}`, { name: `${role.name} bis` });
    await call('PATCH', `/api/v1/roles/${role.roleId}`, { description: 'only the description' });
    await call('PUT', `/api/v1/roles/${role.roleId}/permissions`, { permissions: ['staff.read'] });
    await call('PUT', `/api/v1/roles/${role.roleId}/permissions`, { permissions: ['staff.read'] });
    await call('POST', `/api/v1/roles/${role.roleId}/deactivate`);
    await call('POST', `/api/v1/roles/${role.roleId}/deactivate`);
    await call('POST', `/api/v1/roles/${role.roleId}/reactivate`);

    const changes = (await svc.notices(t, 'auth.role.changed'))
      .filter((n) => n.payload.roleId === role.roleId)
      .map((n) => n.payload.change);
    expect(changes).toEqual(['CREATED', 'RENAMED', 'RECOMPOSED', 'DEACTIVATED', 'REACTIVATED']);

    const staff = svc.stubs.addStaff(t);
    const grants = async () =>
      (await svc.notices(t, 'auth.staffPermissions.changed')).filter((n) => n.payload.staffId === staff.staffId);
    await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${role.roleId}`);
    await call('PUT', `/api/v1/staff/${staff.staffId}/roles/${role.roleId}`);
    await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/clients.read`);
    await call('PUT', `/api/v1/staff/${staff.staffId}/permissions/clients.read`);
    await call('DELETE', `/api/v1/staff/${staff.staffId}/permissions/clients.read`);
    await call('DELETE', `/api/v1/staff/${staff.staffId}/roles/${role.roleId}`);
    await call('DELETE', `/api/v1/staff/${staff.staffId}/roles/${role.roleId}`);
    const written = await grants();
    expect(written).toHaveLength(4);
    expect(written.every((n) => n.actorType === 'STAFF')).toBe(true);
  });
});
