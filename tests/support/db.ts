import { Client } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../../src/database/data-source.options';
import { TenantTransaction } from '../../src/database/tenant-transaction.service';

/** Password migration 001 gives `auth_app` in tests. Never a real one. */
export const TEST_APP_PASSWORD = 'app_password_for_tests_only';

/** The owner URL with the restricted application role swapped in. */
export function appUrlFrom(ownerUrl: string): string {
  const url = new URL(ownerUrl);
  url.username = 'auth_app';
  url.password = TEST_APP_PASSWORD;
  return url.toString();
}

export function ownerUrl(): string {
  const url = process.env.TEST_DB_URL;
  if (!url) throw new Error('TEST_DB_URL is not set - global setup did not run');
  return url;
}

export function appUrl(): string {
  return process.env.TEST_APP_DB_URL ?? appUrlFrom(ownerUrl());
}

/** TenantTransaction over the application role, for a test that runs one service class without the app. */
export async function appTransactions(): Promise<{ db: TenantTransaction; close: () => Promise<void> }> {
  const dataSource = await new DataSource(dataSourceOptions(appUrl())).initialize();
  return { db: new TenantTransaction(dataSource), close: () => dataSource.destroy() };
}

/**
 * A raw `pg` client, bypassing src/persistence entirely. The isolation tests
 * use it on purpose: if isolation depended on application code, these would
 * see data.
 */
export async function rawClient(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Runs statements as `role` with the tenant set, the way the app would. */
export async function inTenant<T>(
  client: Client,
  tenantId: string | null,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query("SELECT set_config('virtue.tenant_id', $1, true)", [tenantId]);
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** The seven tenant-scoped tables (data-model.md). */
export const TENANT_SCOPED = [
  'roles',
  'role_permissions',
  'staff_roles',
  'staff_permissions',
  'credentials',
  'refresh_tokens',
  'secret_capabilities',
] as const;

/**
 * One row in every tenant-scoped table for `tenantId`, written as the owner
 * with the tenant set - so it works whether or not the owner is a superuser.
 */
export async function seedTenant(owner: Client, tenantId: string): Promise<SeededTenant> {
  const ids = {
    roleId: randomUUID(),
    staffId: randomUUID(),
    userId: randomUUID(),
    credentialId: randomUUID(),
  };
  await inTenant(owner, tenantId, async () => {
    const { rows } = await owner.query<{ id: string }>(
      "SELECT id FROM permissions WHERE code = 'clients.read'",
    );
    const permissionId = rows[0].id;
    await owner.query(
      `INSERT INTO roles (id, tenant_id, name, status) VALUES ($1, $2, $3, 'ACTIVE')`,
      [ids.roleId, tenantId, `Recepcion-${ids.roleId.slice(0, 8)}`],
    );
    await owner.query(
      `INSERT INTO role_permissions (id, tenant_id, role_id, permission_id) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), tenantId, ids.roleId, permissionId],
    );
    await owner.query(
      `INSERT INTO staff_roles (id, tenant_id, staff_id, role_id) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), tenantId, ids.staffId, ids.roleId],
    );
    await owner.query(
      `INSERT INTO staff_permissions (id, tenant_id, staff_id, permission_id) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), tenantId, ids.staffId, permissionId],
    );
    await owner.query(
      `INSERT INTO credentials (id, tenant_id, user_id, staff_id) VALUES ($1, $2, $3, $4)`,
      [ids.credentialId, tenantId, ids.userId, ids.staffId],
    );
    await owner.query(
      `INSERT INTO refresh_tokens (id, tenant_id, staff_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '12 hours')`,
      [randomUUID(), tenantId, ids.staffId, digest()],
    );
    await owner.query(
      `INSERT INTO secret_capabilities (id, tenant_id, credential_id, occasion, token_hash, expires_at)
       VALUES ($1, $2, $3, 'ACTIVATION', $4, now() + interval '72 hours')`,
      [randomUUID(), tenantId, ids.credentialId, digest()],
    );
  });
  return { tenantId, ...ids };
}

export interface SeededTenant {
  tenantId: string;
  roleId: string;
  staffId: string;
  userId: string;
  credentialId: string;
}

/** A random 32-byte value, the shape of a stored token hash. */
function digest(): Buffer {
  return createHash('sha256').update(randomUUID()).digest();
}
