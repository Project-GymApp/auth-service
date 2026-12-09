import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { type SeededTenant, TENANT_SCOPED, appUrl, inTenant, ownerUrl, rawClient, seedTenant } from '../support/db';

/**
 * Ported from Organization's RlsWriteGuardTest.
 *
 * A read-only policy passes every read test and still lets one tenant plant
 * rows in another. WITH CHECK is what stops it.
 */
const RLS_VIOLATION = '42501';

describe('isolation: cross-tenant writes are refused', () => {
  let owner: Client;
  let app: Client;
  let a: SeededTenant;
  let b: SeededTenant;
  let permissionId: string;

  beforeAll(async () => {
    owner = await rawClient(ownerUrl());
    app = await rawClient(appUrl());
    a = await seedTenant(owner, randomUUID());
    b = await seedTenant(owner, randomUUID());
    permissionId = (await owner.query<{ id: string }>("SELECT id FROM permissions WHERE code = 'clients.create'"))
      .rows[0].id;
  });

  afterAll(async () => {
    await app.end();
    await owner.end();
  });

  /** An INSERT into `table` claiming tenant A, references taken from A. */
  const insertForA: Record<(typeof TENANT_SCOPED)[number], () => [string, unknown[]]> = {
    roles: () => ['INSERT INTO roles (tenant_id, name) VALUES ($1, $2)', [a.tenantId, `x-${randomUUID()}`]],
    role_permissions: () => [
      'INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)',
      [a.tenantId, a.roleId, permissionId],
    ],
    staff_roles: () => [
      'INSERT INTO staff_roles (tenant_id, staff_id, role_id) VALUES ($1, $2, $3)',
      [a.tenantId, randomUUID(), a.roleId],
    ],
    staff_permissions: () => [
      'INSERT INTO staff_permissions (tenant_id, staff_id, permission_id) VALUES ($1, $2, $3)',
      [a.tenantId, randomUUID(), permissionId],
    ],
    credentials: () => [
      'INSERT INTO credentials (tenant_id, user_id, staff_id) VALUES ($1, $2, $3)',
      [a.tenantId, randomUUID(), randomUUID()],
    ],
    refresh_tokens: () => [
      "INSERT INTO refresh_tokens (tenant_id, staff_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')",
      [a.tenantId, a.staffId, hash()],
    ],
    secret_capabilities: () => [
      "INSERT INTO secret_capabilities (tenant_id, credential_id, occasion, token_hash, expires_at) VALUES ($1, $2, 'RECOVERY', $3, now() + interval '1 hour')",
      [a.tenantId, a.credentialId, hash()],
    ],
  };

  it.each(TENANT_SCOPED)('%s: tenant B cannot INSERT a row for tenant A', async (table) => {
    const [sql, values] = insertForA[table]();
    await expect(inTenant(app, b.tenantId, () => app.query(sql, values))).rejects.toMatchObject({
      code: RLS_VIOLATION,
    });
  });

  it.each(TENANT_SCOPED)('%s: tenant B cannot move its own row into tenant A', async (table) => {
    await expect(
      inTenant(app, b.tenantId, () =>
        app.query(`UPDATE ${table} SET tenant_id = $1 WHERE tenant_id = $2`, [a.tenantId, b.tenantId]),
      ),
    ).rejects.toMatchObject({ code: RLS_VIOLATION });
  });

  it.each(TENANT_SCOPED)("%s: tenant B's UPDATE does not reach tenant A's rows", async (table) => {
    const result = await inTenant(app, b.tenantId, () =>
      app.query(`UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`, [a.tenantId]),
    );
    expect(result.rowCount).toBe(0);
  });

  // The control: the same insert succeeds for its own tenant, so the refusals
  // above are the policy, not a malformed statement.
  it.each(TENANT_SCOPED)('%s: tenant A can INSERT its own row', async (table) => {
    const [sql, values] = insertForA[table]();
    await expect(inTenant(app, a.tenantId, () => app.query(sql, values))).resolves.toBeDefined();
  });
});

function hash(): Buffer {
  return createHash('sha256').update(randomUUID()).digest();
}
