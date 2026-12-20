import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import type { TenantTransaction } from '../../src/database/tenant-transaction.service';
import { CatalogService } from '../../src/permissions/catalog.service';
import { EffectivePermissionsService } from '../../src/permissions/effective-permissions.service';
import { appTransactions, inTenant, ownerUrl, rawClient } from '../support/db';

/**
 * Resolution is SQL over row-level-secured tables, so it is tested
 * against PostgreSQL rather than a mock of it.
 */
describe('effective permissions', () => {
  let owner: Client;
  let db: TenantTransaction;
  let catalog: CatalogService;
  let close: () => Promise<void>;
  let tenant: string;

  beforeAll(async () => {
    ({ db, close } = await appTransactions());
    catalog = new CatalogService(db);
    owner = await rawClient(ownerUrl());
  });

  afterAll(async () => {
    await owner.end();
    await close();
  });

  beforeEach(() => {
    tenant = randomUUID();
  });

  const resolve = (staffId: string, t = tenant) => db.run(t, (em) => new EffectivePermissionsService(catalog).resolve(em, staffId));

  async function role(codes: string[], opts: { protected?: boolean; status?: string; tenantId?: string } = {}) {
    const t = opts.tenantId ?? tenant;
    const id = randomUUID();
    await inTenant(owner, t, async () => {
      await owner.query('INSERT INTO roles (id, tenant_id, name, protected, status) VALUES ($1, $2, $3, $4, $5)', [
        id,
        t,
        `r-${id.slice(0, 8)}`,
        opts.protected ?? false,
        opts.status ?? 'ACTIVE',
      ]);
      for (const code of codes) {
        await owner.query(
          'INSERT INTO role_permissions (tenant_id, role_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = $3',
          [t, id, code],
        );
      }
    });
    return id;
  }

  const assign = (staffId: string, roleId: string, t = tenant) =>
    inTenant(owner, t, () =>
      owner.query('INSERT INTO staff_roles (tenant_id, staff_id, role_id) VALUES ($1, $2, $3)', [t, staffId, roleId]),
    );

  const grant = (staffId: string, code: string, t = tenant) =>
    inTenant(owner, t, () =>
      owner.query(
        'INSERT INTO staff_permissions (tenant_id, staff_id, permission_id) SELECT $1, $2, id FROM permissions WHERE code = $3',
        [t, staffId, code],
      ),
    );

  it('no role and no grant: nothing', async () => {
    await expect(resolve(randomUUID())).resolves.toEqual([]);
  });

  it('direct grants only', async () => {
    const staff = randomUUID();
    await grant(staff, 'clients.create');
    await expect(resolve(staff)).resolves.toEqual(['clients.create']);
  });

  it('overlapping roles and grants: the union, once each', async () => {
    const staff = randomUUID();
    await assign(staff, await role(['clients.read', 'clients.update']));
    await assign(staff, await role(['clients.read', 'staff.read']));
    await grant(staff, 'clients.read');
    await grant(staff, 'clients.create');
    await expect(resolve(staff)).resolves.toEqual(['clients.create', 'clients.read', 'clients.update', 'staff.read']);
  });

  it('an inactive role grants nothing, and its assignment survives for reactivation', async () => {
    const staff = randomUUID();
    const r = await role(['branches.read'], { status: 'INACTIVE' });
    await assign(staff, r);
    await expect(resolve(staff)).resolves.toEqual([]);
    await inTenant(owner, tenant, () => owner.query("UPDATE roles SET status = 'ACTIVE' WHERE id = $1", [r]));
    await expect(resolve(staff)).resolves.toEqual(['branches.read']);
  });

  it('removed assignments, compositions and grants grant nothing', async () => {
    const staff = randomUUID();
    const r = await role(['tenant.read', 'tenant.update']);
    await assign(staff, r);
    await grant(staff, 'roles.read');
    await inTenant(owner, tenant, async () => {
      await owner.query(
        "UPDATE role_permissions SET removed_at = now() WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE code = 'tenant.update')",
        [r],
      );
      await owner.query('UPDATE staff_permissions SET removed_at = now() WHERE staff_id = $1', [staff]);
    });
    await expect(resolve(staff)).resolves.toEqual(['tenant.read']);
    await inTenant(owner, tenant, () => owner.query('UPDATE staff_roles SET removed_at = now() WHERE staff_id = $1', [staff]));
    await expect(resolve(staff)).resolves.toEqual([]);
  });

  it('the protected role is the whole catalog, with no composition rows', async () => {
    const staff = randomUUID();
    await assign(staff, await role([], { protected: true }));
    const all = await catalog.all();
    expect(all).toHaveLength(41); // 27 + Membership & Billing five + activity.read + subscription.read/manage + client_access.write + Scheduling five
    await expect(resolve(staff)).resolves.toEqual([...all].sort());
  });

  it("another tenant's grants to the same staff id are invisible", async () => {
    const staff = randomUUID();
    const other = randomUUID();
    await assign(staff, await role(['roles.write'], { tenantId: other }), other);
    await grant(staff, 'roles.read', other);
    await expect(resolve(staff)).resolves.toEqual([]);
    await expect(resolve(staff, other)).resolves.toEqual(['roles.read', 'roles.write']);
  });
});
