import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';

/**
 * C12 - why an employee can do what they can (FR-064, US10).
 *
 * Administrative display only. No service may use it to authorize a request
 * (FR-068): sessions carry their permissions, verified locally.
 *
 * Needs only this service's database (FR-093). An employee this gym holds
 * nothing about - no credential, and no assignment or grant, live or removed -
 * is not found, which is also exactly what another gym's employee looks like
 * (AS-3).
 */
export interface AuthorizationView {
  readonly staffId: string;
  readonly fromRoles: Array<{ roleId: string; roleName: string; protected: boolean; permissions: string[] }>;
  readonly direct: string[];
  readonly effective: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuthorizationService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly catalog: CatalogService,
    private readonly permissions: EffectivePermissionsService,
  ) {}

  view(session: Session, staffId: string): Promise<AuthorizationView> {
    return authorizationView(this.db, session, staffId, this.catalog, this.permissions);
  }
}

async function authorizationView(
  db: TenantTransaction,
  session: Session,
  staffId: string,
  catalog: CatalogService,
  permissions: EffectivePermissionsService,
): Promise<AuthorizationView> {
  if (!UUID.test(staffId)) throw ApiError.notFound();
  const staff = staffId.toLowerCase();
  return db.run(session.tenantId, async (em) => {
    const known = await em.query<unknown[]>(
      `SELECT 1 FROM credentials WHERE staff_id = $1
       UNION ALL SELECT 1 FROM staff_roles WHERE staff_id = $1
       UNION ALL SELECT 1 FROM staff_permissions WHERE staff_id = $1
       LIMIT 1`,
      [staff],
    );
    if (!known.length) throw ApiError.notFound();

    // Only ACTIVE roles grant anything, so only they are listed: the union of
    // what is shown is exactly `effective`.
    const roles = await em.query<{ id: string; name: string; protected: boolean; codes: string[] }[]>(
      `SELECT r.id, r.name, r.protected,
              ARRAY(SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                     WHERE rp.role_id = r.id AND rp.removed_at IS NULL ORDER BY p.code) AS codes
         FROM staff_roles sr JOIN roles r ON r.tenant_id = sr.tenant_id AND r.id = sr.role_id
        WHERE sr.staff_id = $1 AND sr.removed_at IS NULL AND r.status = 'ACTIVE'
        ORDER BY r.name`,
      [staff],
    );
    const direct = await em.query<{ code: string }[]>(
      `SELECT p.code FROM staff_permissions sp JOIN permissions p ON p.id = sp.permission_id
        WHERE sp.staff_id = $1 AND sp.removed_at IS NULL ORDER BY p.code`,
      [staff],
    );
    const all = [...(await catalog.all())];
    return {
      staffId: staff,
      fromRoles: roles.map((r) => ({
        roleId: r.id,
        roleName: r.name,
        protected: r.protected,
        // The protected role holds no composition rows; it is the whole catalog (R-012).
        permissions: r.protected ? all : r.codes,
      })),
      direct: direct.map((r) => r.code),
      effective: await permissions.resolve(em, staff),
    };
  });
}
