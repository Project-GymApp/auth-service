import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The schema, as TypeORM migrations. Each wraps one SQL file
 * from `sql/`, run verbatim by the owner role: roles, grants and row-level
 * security policies cannot be expressed as entities. Forward only.
 *
 * TypeORM orders migrations by the 13-digit number ending each name.
 */
type MigrationClass = new () => MigrationInterface;

function sqlMigration(name: string, file: string, prepare?: (qr: QueryRunner) => Promise<unknown>): MigrationClass {
  return class implements MigrationInterface {
    readonly name = name;

    async up(qr: QueryRunner): Promise<void> {
      if (prepare) await prepare(qr);
      await qr.query(readFileSync(join(__dirname, 'sql', file), 'utf8'));
    }

    async down(): Promise<void> {
      throw new Error('migrations are forward only');
    }
  };
}

/**
 * `appPassword` is the application role's password. Migration 001 receives it
 * as a transaction-local setting, bound as a parameter - never spliced into SQL.
 */
export function migrations(appPassword: string): MigrationClass[] {
  return [
    sqlMigration('RolesAndGrants0000000000001', '001_roles_and_grants.sql', (qr) =>
      qr.query("SELECT set_config('virtue.app_password', $1, true)", [appPassword]),
    ),
    sqlMigration('Permissions0000000000002', '002_permissions.sql'),
    sqlMigration('Roles0000000000003', '003_roles.sql'),
    sqlMigration('Credentials0000000000004', '004_credentials.sql'),
    sqlMigration('Outboxes0000000000005', '005_outboxes.sql'),
    sqlMigration('ClientAssertions0000000000006', '006_client_assertions.sql'),
    sqlMigration('CatalogPermissions0000000000007', '007_catalog_permissions.sql'),
    sqlMigration('BillingPermissions0000000000008', '008_billing_permissions.sql'),
    sqlMigration('ReportingPermissions0000000000009', '009_reporting_permissions.sql'),
    sqlMigration('SubscriptionPermissions0000000000010', '010_subscription_permissions.sql'),
    sqlMigration('ClientAccess0000000000011', '011_client_access.sql'),
    sqlMigration('ClientAccessPermission0000000000012', '012_client_access_permission.sql'),
    sqlMigration('ClientMessages0000000000013', '013_client_messages.sql'),
    sqlMigration('SchedulingPermissions0000000000014', '014_scheduling_permissions.sql'),
    sqlMigration('Operators0000000000015', '015_operators.sql'),
  ];
}
