import { Injectable } from '@nestjs/common';
import type { AuthorizationView } from './interfaces/authorization-view.interface';
import { isUUID } from 'class-validator';
import { In, IsNull } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { CatalogService } from '../permissions/catalog.service';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';
import { RolePermission } from '../roles/entities/role-permission.entity';
import { Role } from '../roles/entities/role.entity';
import { Credential } from '../sign-in/entities/credential.entity';
import { StaffPermission } from './entities/staff-permission.entity';
import { StaffRole } from './entities/staff-role.entity';

/**
 * The authorization view - why an employee can do what they can.
 *
 * Administrative display only. No service may use it to authorize a request: sessions carry their permissions, verified locally.
 *
 * Needs only this service's database. An employee this gym holds
 * nothing about - no credential, and no assignment or grant, live or removed -
 * is not found, which is also exactly what another gym's employee looks like.
 */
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
  if (!isUUID(staffId, 'loose')) throw ApiError.notFound();
  const staff = staffId.toLowerCase();
  return db.run(session.tenantId, async (em) => {
    const credential = await em.findOneBy(Credential, { staffId: staff });
    const known =
      credential !== null ||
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
      access: credential === null ? 'NONE' : credential.passwordHash === null ? 'PENDING' : 'ACTIVE',
      fromRoles: await Promise.all(
        roles.map(async (r) => ({
          roleId: r.id,
          roleName: r.name,
          protected: r.protected,
          // The protected role holds no composition rows; it is the whole catalog.
          permissions: r.protected ? all : await codesOf(r.id),
        })),
      ),
      direct: await catalog.codes(grants.map((g) => g.permissionId)),
      effective: await permissions.resolve(em, staff),
    };
  });
}
