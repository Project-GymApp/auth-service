import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { RunningService, type Gym } from '../support/service';
import { appUrl } from '../support/db';

/**
 * User Story 7 (FR-053-FR-057, SC-023, SC-024, research R-012): the owner-level
 * role cannot be deactivated, reduced, or left without a holder; it can be
 * renamed and given to more people; the catalog growing extends it alone.
 */
describe('the protected role', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };
  let owner: string;
  let protectedId: string;

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
    owner = (await svc.session(gym, gym.secret)).accessToken;
    const roles = (await (await svc.authed(owner, '/api/v1/roles')).json()) as {
      items: Array<{ roleId: string; protected: boolean }>;
    };
    protectedId = roles.items.find((r) => r.protected)!.roleId;
  });

  afterAll(() => svc.close());

  const call = (method: string, path: string, body?: unknown) =>
    svc.authed(owner, path, { method, body });

  async function refusedAsProtected(res: Response): Promise<string> {
    expect(res.status).toBe(409);
    const body = (await res.json()) as { type: string; detail: string };
    expect(body.type).toBe('https://virtue.app/errors/protected-role');
    return body.detail;
  }

  it('AS-1: deactivation is refused, naming the protection', async () => {
    expect(
      await refusedAsProtected(await call('POST', `/api/v1/roles/${protectedId}/deactivate`)),
    ).toMatch(/cannot be deactivated/);
    const role = (await (await call('GET', `/api/v1/roles/${protectedId}`)).json()) as {
      status: string;
    };
    expect(role.status).toBe('ACTIVE');
  });

  it('AS-2: any recomposition is refused - it always grants the whole catalog', async () => {
    const all = await svc.w.catalog.all();
    for (const permissions of [[], all.slice(1), [...all]]) {
      expect(
        await refusedAsProtected(
          await call('PUT', `/api/v1/roles/${protectedId}/permissions`, { permissions }),
        ),
      ).toMatch(/whole catalog/);
    }
    const role = (await (await call('GET', `/api/v1/roles/${protectedId}`)).json()) as {
      permissions: string[];
    };
    expect(role.permissions).toEqual([...all]);
    expect(
      (
        await svc.owner.query(
          'SELECT count(*)::int AS n FROM role_permissions WHERE role_id = $1',
          [protectedId],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  it('AS-3, AS-4: the last holder cannot be unassigned; with two, one can', async () => {
    expect(
      await refusedAsProtected(
        await call('DELETE', `/api/v1/staff/${gym.owner.staffId}/roles/${protectedId}`),
      ),
    ).toMatch(/last holder/);

    const second = svc.stubs.addStaff(gym.tenant.tenantId);
    expect((await call('PUT', `/api/v1/staff/${second.staffId}/roles/${protectedId}`)).status).toBe(
      204,
    ); // FR-055
    expect(
      (await call('DELETE', `/api/v1/staff/${second.staffId}/roles/${protectedId}`)).status,
    ).toBe(204);
    await refusedAsProtected(
      await call('DELETE', `/api/v1/staff/${gym.owner.staffId}/roles/${protectedId}`),
    );
  });

  it('SC-023: two concurrent unassignments of the last two holders leave one', async () => {
    const g = await svc.activatedOwner();
    const token = (await svc.session(g, g.secret)).accessToken;
    const roles = (await (await svc.authed(token, '/api/v1/roles')).json()) as {
      items: Array<{ roleId: string; protected: boolean }>;
    };
    const pid = roles.items.find((r) => r.protected)!.roleId;
    const second = svc.stubs.addStaff(g.tenant.tenantId);
    await svc.authed(token, `/api/v1/staff/${second.staffId}/roles/${pid}`, { method: 'PUT' });

    const statuses = await Promise.all(
      [g.owner.staffId, second.staffId].map((s) =>
        svc
          .authed(token, `/api/v1/staff/${s}/roles/${pid}`, { method: 'DELETE' })
          .then((r) => r.status),
      ),
    );
    expect(statuses.sort()).toEqual([204, 409]);
    const live = await svc.owner.query(
      'SELECT count(*)::int AS n FROM staff_roles WHERE role_id = $1 AND removed_at IS NULL',
      [pid],
    );
    expect(live.rows[0].n).toBe(1);
  });

  it('AS-5: renaming succeeds and the role stays protected', async () => {
    const res = await call('PATCH', `/api/v1/roles/${protectedId}`, {
      name: `Propietario ${randomUUID().slice(0, 6)}`,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ protected: true, status: 'ACTIVE' });
  });

  it('FR-057: protection cannot be set, cleared or conferred through the API', async () => {
    const created = await call('POST', '/api/v1/roles', {
      name: `x ${randomUUID()}`,
      permissions: [],
      protected: true,
    });
    expect(created.status).toBe(400);
    expect((await call('PATCH', `/api/v1/roles/${protectedId}`, { protected: false })).status).toBe(
      400,
    );
  });

  it('AS-7: an ordinary role can be deactivated, reduced and fully unassigned', async () => {
    const role = (await (
      await call('POST', '/api/v1/roles', {
        name: `Ordinario ${randomUUID().slice(0, 6)}`,
        permissions: ['clients.read'],
      })
    ).json()) as {
      roleId: string;
    };
    const holder = svc.stubs.addStaff(gym.tenant.tenantId);
    await call('PUT', `/api/v1/staff/${holder.staffId}/roles/${role.roleId}`);
    expect(
      (await call('PUT', `/api/v1/roles/${role.roleId}/permissions`, { permissions: [] })).status,
    ).toBe(200);
    expect(
      (await call('DELETE', `/api/v1/staff/${holder.staffId}/roles/${role.roleId}`)).status,
    ).toBe(204);
    expect((await call('POST', `/api/v1/roles/${role.roleId}/deactivate`)).status).toBe(200);
  });

  it('the database refuses deactivating it too, whatever the application does', async () => {
    const app = new Client({ connectionString: appUrl() });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query("SELECT set_config('virtue.tenant_id', $1, true)", [gym.tenant.tenantId]);
      await expect(
        app.query("UPDATE roles SET status = 'INACTIVE' WHERE protected"),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'roles_protected_active',
      });
    } finally {
      await app.query('ROLLBACK');
      await app.end();
    }
  });

  it("AS-6, SC-024: a new catalog code extends every gym's protected role and changes no other role", async () => {
    const other = await svc.activatedOwner();
    const ordinary = (await (
      await call('POST', '/api/v1/roles', {
        name: `Antes ${randomUUID().slice(0, 6)}`,
        permissions: ['clients.read'],
      })
    ).json()) as {
      roleId: string;
    };
    // Only these two gyms: suites running alongside add compositions of their own.
    const compositions = async () =>
      (
        await svc.owner.query(
          'SELECT count(*)::int AS n FROM role_permissions WHERE tenant_id = ANY($1::uuid[])',
          [[gym.tenant.tenantId, other.tenant.tenantId]],
        )
      ).rows[0].n as number;
    const before = await compositions();

    // A migration adds one code; the service restarts to load it.
    const module = `reports_${randomUUID().slice(0, 6)}`;
    const code = `${module}.read`;
    await svc.owner.query(
      "INSERT INTO permissions (code, module, name, description) VALUES ($1, $2, 'Reports', 'Read reports')",
      [code, module],
    );
    try {
      await svc.restart();
      for (const g of [gym, other]) {
        const { accessToken } = await svc.session(g, g.secret);
        expect((await svc.w.tokens.verify(accessToken)).perms).toContain(code);
      }
      const role = (await (
        await svc.authed(
          (await svc.session(gym, gym.secret)).accessToken,
          `/api/v1/roles/${ordinary.roleId}`,
        )
      ).json()) as {
        permissions: string[];
      };
      expect(role.permissions).toEqual(['clients.read']);
      expect(await compositions()).toBe(before);
    } finally {
      await svc.owner.query('DELETE FROM permissions WHERE code = $1', [code]);
      await svc.restart();
    }
  });
});
