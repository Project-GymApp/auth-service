import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { TENANT_SCOPED, appUrl, inTenant, ownerUrl, rawClient, seedTenant } from '../support/db';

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

  it.each(TENANT_SCOPED)('%s returns its row to its own tenant', async (table) => {
    const { rows } = await inTenant(app, tenantA, () =>
      app.query(`SELECT * FROM ${table} WHERE tenant_id = $1`, [tenantA]),
    );
    expect(rows).toHaveLength(1);
  });

  it('a blank tenant setting reads as no tenant, not as an error', async () => {
    await inTenant(app, null, async () => {
      await app.query("SELECT set_config('virtue.tenant_id', '', true)");
      const { rows } = await app.query('SELECT * FROM credentials');
      expect(rows).toHaveLength(0);
    });
  });
});
