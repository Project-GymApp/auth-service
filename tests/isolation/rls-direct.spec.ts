import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { TENANT_SCOPED, appUrl, inTenant, ownerUrl, rawClient, seedTenant } from '../support/db';

/**
 * Ported from 002's RlsDirectTest (SC-002).
 *
 * Queries as `auth_app` over a raw `pg` client, bypassing src/persistence
 * entirely. If isolation depended on application code, these would see data.
 */
describe('isolation: direct SQL as the application role', () => {
  let owner: Client;
  let app: Client;
  let tenantA: string;

  beforeAll(async () => {
    owner = await rawClient(ownerUrl());
    app = await rawClient(appUrl());
    tenantA = randomUUID();
    await seedTenant(owner, tenantA);
  });

  afterAll(async () => {
    await app.end();
    await owner.end();
  });

  it.each(TENANT_SCOPED)('%s returns zero rows with no tenant set', async (table) => {
    const { rows } = await inTenant(app, null, () => app.query(`SELECT * FROM ${table}`));
    expect(rows).toHaveLength(0);
  });

  it.each(TENANT_SCOPED)('%s returns zero rows to another tenant', async (table) => {
    const { rows } = await inTenant(app, randomUUID(), () => app.query(`SELECT * FROM ${table}`));
    expect(rows).toHaveLength(0);
  });

  // The control. Without it, "nothing is readable" is indistinguishable from
  // "isolation works" (isolation-pattern, *The control that suite needs*).
  it.each(TENANT_SCOPED)('%s returns its row to its own tenant', async (table) => {
    const { rows } = await inTenant(app, tenantA, () =>
      app.query(`SELECT * FROM ${table} WHERE tenant_id = $1`, [tenantA]),
    );
    expect(rows).toHaveLength(1);
  });

  // A pooled connection carries '' into the next borrower after SET LOCAL;
  // without NULLIF the cast fails and an unscoped read becomes an error.
  it('a blank tenant setting reads as no tenant, not as an error', async () => {
    await inTenant(app, null, async () => {
      await app.query("SELECT set_config('virtue.tenant_id', '', true)");
      const { rows } = await app.query('SELECT * FROM credentials');
      expect(rows).toHaveLength(0);
    });
  });
});
