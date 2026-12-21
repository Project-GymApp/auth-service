import type { Client } from 'pg';
import { ownerUrl, rawClient } from '../support/db';

/**
 * Ported from Organization's DatabaseRoleTest.
 *
 * Row-level security is only unbypassable while the application's role stays
 * powerless. Granting it BYPASSRLS would remove every isolation guarantee in
 * the service and break no functional test whatsoever. This is the guard -
 * and against a well-meaning DELETE grant on history.
 */
const APP_ROLE = 'auth_app';
// client_assertions: used-assertion ids, dropped once expired - not history (001 C21, migration 006).
const DELETABLE = ['client_assertions', 'credentials', 'delivery_outbox'];

describe('isolation: the application role', () => {
  let owner: Client;

  beforeAll(async () => {
    owner = await rawClient(ownerUrl());
  });

  afterAll(async () => {
    await owner.end();
  });

  async function tables(): Promise<string[]> {
    const { rows } = await owner.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations'",
    );
    return rows.map((r) => r.tablename).sort();
  }

  async function has(table: string, privilege: string): Promise<boolean> {
    const { rows } = await owner.query<{ ok: boolean }>('SELECT has_table_privilege($1, $2, $3) AS ok', [
      APP_ROLE,
      table,
      privilege,
    ]);
    return rows[0].ok;
  }

  it('cannot bypass the policies', async () => {
    const { rows } = await owner.query(
      'SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = $1',
      [APP_ROLE],
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it('owns no table', async () => {
    const { rows } = await owner.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tableowner = $1", [
      APP_ROLE,
    ]);
    expect(rows).toEqual([]);
  });

  it('holds DELETE on exactly client_assertions, credentials and delivery_outbox', async () => {
    const deletable: string[] = [];
    for (const t of await tables()) if (await has(t, 'DELETE')) deletable.push(t);
    expect(deletable).toEqual(DELETABLE);
  });

  it('holds only SELECT on the permission catalog', async () => {
    expect(await has('permissions', 'SELECT')).toBe(true);
    for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) expect(await has('permissions', p)).toBe(false);
  });

  it('adds to what was done to operators, and never rewrites it', async () => {
    for (const p of ['SELECT', 'INSERT']) expect(await has('operator_actions', p)).toBe(true);
    for (const p of ['UPDATE', 'DELETE', 'TRUNCATE']) expect(await has('operator_actions', p)).toBe(false);
  });

  it('can still do its job on every other table', async () => {
    for (const t of (await tables()).filter((x) => x !== 'permissions' && x !== 'operator_actions')) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE']) {
        expect({ t, p, granted: await has(t, p) }).toEqual({ t, p, granted: true });
      }
      expect({ t, truncate: await has(t, 'TRUNCATE') }).toEqual({ t, truncate: false });
    }
  });
});
