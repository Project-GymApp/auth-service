import type { Client } from 'pg';
import { TENANT_SCOPED, ownerUrl, rawClient } from '../support/db';

const DELIBERATELY_UNSCOPED_WITH_TENANT = ['outbox', 'delivery_outbox'];

describe('isolation: schema audit', () => {
  let owner: Client;

  beforeAll(async () => {
    owner = await rawClient(ownerUrl());
  });

  afterAll(async () => {
    await owner.end();
  });

  it('every table with a tenant_id column, but the two outboxes, has RLS enabled AND forced with a policy', async () => {
    const { rows } = await owner.query<{ table: string; enabled: boolean; forced: boolean; policies: string }>(`
      SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE c.relkind = 'r'
         AND EXISTS (SELECT 1 FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);

    const scoped = rows.filter((r) => !DELIBERATELY_UNSCOPED_WITH_TENANT.includes(r.table));
    for (const r of scoped) {
      expect({ table: r.table, enabled: r.enabled, forced: r.forced }).toEqual({
        table: r.table,
        enabled: true,
        forced: true,
      });
      expect(Number(r.policies)).toBeGreaterThan(0);
    }
    expect(scoped.map((r) => r.table).sort()).toEqual([...TENANT_SCOPED].sort());
  });

  it('only a message to an operator may name no gym', async () => {
    const insert = (tenant: string, type: string) =>
      owner.query(`INSERT INTO delivery_outbox (id, tenant_id, message_type, ciphertext, iv, auth_tag, not_after, occurred_at)
                   VALUES (gen_random_uuid(), ${tenant}, '${type}', '', '', '', now(), now())`);
    await expect(insert('NULL', 'ACTIVATION')).rejects.toThrow(/delivery_outbox_tenant/);
    await expect(insert('gen_random_uuid()', 'OPERATOR_INVITATION')).rejects.toThrow(/delivery_outbox_tenant/);
  });

  it('an operator is ACTIVE with a password and a phone, and keeps neither otherwise', async () => {
    const insert = (state: string, password: string, phone: string) =>
      owner.query(`INSERT INTO operators (name, email, email_key, state, password_hash, totp_secret)
                   VALUES ('JuliÃ¡n Rojas', 'j@example.com', gen_random_uuid()::text, '${state}', ${password}, ${phone})`);
    for (const [password, phone] of [['NULL', 'NULL'], ["'hash'", 'NULL'], ['NULL', "'key'"]]) {
      await expect(insert('ACTIVE', password, phone)).rejects.toThrow(/operators_active/);
    }
    for (const state of ['INVITED', 'DEACTIVATED']) await expect(insert(state, "'hash'", 'NULL')).rejects.toThrow(/operators_active/);
  });

  it('no table without a tenant_id has appeared unaccounted for', async () => {
    const { rows } = await owner.query<{ table: string }>(`
      SELECT c.relname AS table FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE c.relkind = 'r'
         AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                          WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)`);
    expect(rows.map((r) => r.table).sort()).toEqual([
      'client_assertions',
      'migrations',
      'operator_actions',
      'operator_links',
      'operator_sessions',
      'operators',
      'permissions',
    ]);
  });
});
