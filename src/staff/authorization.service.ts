import { Injectable } from '@nestjs/common';
import { In, IsNull } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';
import { RolePermission } from '../roles/entities/role-permission.entity';
import { Role } from '../roles/entities/role.entity';
import { Credential } from '../sign-in/entities/credential.entity';
import { StaffPermission } from './entities/staff-permission.entity';
import { StaffRole } from './entities/staff-role.entity';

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
    const known =
      (await em.exists(Credential, { where: { staffId: staff } })) ||
      (await em.exists(StaffRole, { where: { staffId: staff } })) ||
      (await em.exists(StaffPermission, { where: { staffId: staff } }));
    if (!known) throw ApiError.notFound();

    // Only ACTIVE roles grant anything, so only they are listed: the union of
    // what is shown is exactly `effective`.
    const roles = await em
      .createQueryBuilder(Role, 'r')
      .innerJoin(StaffRole, 'sr', 'sr.tenantId = r.tenantId AND sr.roleId = r.id')
      .where('sr.staffId = :staff AND sr.removedAt IS NULL AND r.status = :active', { staff, active: 'ACTIVE' })
      .orderBy('r.name')
      .getMany();
    const composition = roles.length
      ? await em.find(RolePermission, { where: { roleId: In(roles.map((r) => r.id)), removedAt: IsNull() } })
      : [];
    const grants = await em.find(StaffPermission, { where: { staffId: staff, removedAt: IsNull() } });
    const all = [...(await catalog.all())];
    const codesOf = (roleId: string) => catalog.codes(composition.filter((c) => c.roleId === roleId).map((c) => c.permissionId));
    return {
      staffId: staff,
      fromRoles: await Promise.all(
        roles.map(async (r) => ({
          roleId: r.id,
          roleName: r.name,
          protected: r.protected,
          // The protected role holds no composition rows; it is the whole catalog (R-012).
          permissions: r.protected ? all : await codesOf(r.id),
        })),
      ),
      direct: await catalog.codes(grants.map((g) => g.permissionId)),
      effective: await permissions.resolve(em, staff),
    };
  });
}
