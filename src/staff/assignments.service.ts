import { Injectable } from '@nestjs/common';
import { type EntityManager, type EntityTarget, IsNull, type ObjectLiteral } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';
import { CredentialsService } from '../sign-in/credentials.service';
import { protectedRole, unknownPermission, RolesService } from '../roles/roles.service';
import { StaffPermission } from './entities/staff-permission.entity';
import { StaffRole } from './entities/staff-role.entity';

/**
 * Role assignment and direct grants (FR-047-FR-051, FR-054).
 *
 * Granting asks People (C4) first: the employee must exist, be active and
 * belong to this gym - unknown, inactive and another gym's are one 404
 * (FR-051). `PUT` is idempotent; `DELETE` is an unassignment recorded as
 * `removed_at`, never a physical delete (FR-050). Every change that changed
 * something writes `auth.staffPermissions.changed`.
 *
 * The protected role's last live holder cannot be removed. The role row is
 * locked before holders are counted, so two concurrent removals of the last
 * two holders cannot both succeed (research R-012).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AssignmentsService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly roles: RolesService,
    private readonly catalog: CatalogService,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
  ) {}

  async assignRole(session: Session, staffId: string, roleId: string): Promise<void> {
    const staff = await this.confirm(session, staffId);
    await this.db.run(session.tenantId, async (em) => {
      await this.roles.find(em, roleId);
      // A live assignment already there is no change: the partial unique index turns it away.
      if (await this.insertIfAbsent(em, StaffRole, { tenantId: session.tenantId, staffId: staff, roleId })) {
        await this.changed(em, session, staff);
      }
    });
  }

  async removeRole(session: Session, staffId: string, roleId: string): Promise<void> {
    if (!UUID.test(staffId)) throw ApiError.notFound();
    const staff = staffId.toLowerCase();
    await this.db.run(session.tenantId, async (em) => {
      const role = await this.roles.find(em, roleId, true); // locks the role row
      if (role.protected) {
        const holders = await em.find(StaffRole, { where: { roleId, removedAt: IsNull() } });
        if (holders.length === 1 && holders[0].staffId === staff) {
          throw protectedRole('Its last holder cannot be removed; assign it to someone else first (FR-054, FR-055).');
        }
      }
      const { affected } = await em.update(StaffRole, { staffId: staff, roleId, removedAt: IsNull() }, { removedAt: () => 'now()' });
      if (affected) await this.changed(em, session, staff);
    });
  }

  async grant(session: Session, staffId: string, code: string): Promise<void> {
    const { ids } = await this.catalog.resolve([code]);
    if (!ids.length) throw unknownPermission();
    const staff = await this.confirm(session, staffId);
    await this.db.run(session.tenantId, async (em) => {
      if (await this.insertIfAbsent(em, StaffPermission, { tenantId: session.tenantId, staffId: staff, permissionId: ids[0] })) {
        await this.changed(em, session, staff);
      }
    });
  }

  async revoke(session: Session, staffId: string, code: string): Promise<void> {
    const { ids } = await this.catalog.resolve([code]);
    if (!ids.length || !UUID.test(staffId)) throw ApiError.notFound();
    const staff = staffId.toLowerCase();
    await this.db.run(session.tenantId, async (em) => {
      const { affected } = await em.update(
        StaffPermission,
        { staffId: staff, permissionId: ids[0], removedAt: IsNull() },
        { removedAt: () => 'now()' },
      );
      if (affected) await this.changed(em, session, staff);
    });
  }

  /** True when the row went in; false when a live one was already there. */
  private async insertIfAbsent<T extends ObjectLiteral>(
    em: EntityManager,
    entity: EntityTarget<T>,
    values: QueryDeepPartialEntity<T>,
  ): Promise<boolean> {
    const { raw } = await em.createQueryBuilder().insert().into(entity).values(values).orIgnore().returning('id').execute();
    return (raw as unknown[]).length > 0;
  }

  /** C4 before anything is written. */
  private async confirm(session: Session, staffId: string): Promise<string> {
    if (!UUID.test(staffId)) throw ApiError.notFound();
    return (await this.credentials.confirmStaff(session.tenantId, staffId.toLowerCase())).staffId;
  }

  private changed(em: EntityManager, session: Session, staffId: string): Promise<string> {
    return this.outbox.notice(em, {
      tenantId: session.tenantId,
      eventType: 'auth.staffPermissions.changed',
      actorStaffId: session.staffId,
      payload: { staffId },
    });
  }
}
