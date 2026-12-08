import { Injectable } from '@nestjs/common';
import { withTenant, type Tx } from '../database/db';
import { OutboxService } from '../messaging/outbox.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';
import { CredentialsService } from '../sign-in/credentials.service';
import { protectedRole, unknownPermission, RolesService } from '../roles/roles.service';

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
    private readonly roles: RolesService,
    private readonly catalog: CatalogService,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
  ) {}

  async assignRole(session: Session, staffId: string, roleId: string): Promise<void> {
    const staff = await this.confirm(session, staffId);
    await withTenant(session.tenantId, async (tx) => {
      await this.roles.find(tx, roleId);
      const { rowCount } = await tx.query(
        `INSERT INTO staff_roles (tenant_id, staff_id, role_id) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, staff_id, role_id) WHERE removed_at IS NULL DO NOTHING`,
        [session.tenantId, staff, roleId],
      );
      if (rowCount) await this.changed(tx, session, staff);
    });
  }

  async removeRole(session: Session, staffId: string, roleId: string): Promise<void> {
    if (!UUID.test(staffId)) throw ApiError.notFound();
    const staff = staffId.toLowerCase();
    await withTenant(session.tenantId, async (tx) => {
      const role = await this.roles.find(tx, roleId, true); // locks the role row
      if (role.protected) {
        const { rows } = await tx.query<{ staff_id: string }>(
          'SELECT staff_id FROM staff_roles WHERE role_id = $1 AND removed_at IS NULL',
          [roleId],
        );
        if (rows.length === 1 && rows[0].staff_id === staff) {
          throw protectedRole('Its last holder cannot be removed; assign it to someone else first (FR-054, FR-055).');
        }
      }
      const { rowCount } = await tx.query(
        'UPDATE staff_roles SET removed_at = now() WHERE staff_id = $1 AND role_id = $2 AND removed_at IS NULL',
        [staff, roleId],
      );
      if (rowCount) await this.changed(tx, session, staff);
    });
  }

  async grant(session: Session, staffId: string, code: string): Promise<void> {
    const { ids } = await this.catalog.resolve([code]);
    if (!ids.length) throw unknownPermission();
    const staff = await this.confirm(session, staffId);
    await withTenant(session.tenantId, async (tx) => {
      const { rowCount } = await tx.query(
        `INSERT INTO staff_permissions (tenant_id, staff_id, permission_id) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, staff_id, permission_id) WHERE removed_at IS NULL DO NOTHING`,
        [session.tenantId, staff, ids[0]],
      );
      if (rowCount) await this.changed(tx, session, staff);
    });
  }

  async revoke(session: Session, staffId: string, code: string): Promise<void> {
    const { ids } = await this.catalog.resolve([code]);
    if (!ids.length || !UUID.test(staffId)) throw ApiError.notFound();
    const staff = staffId.toLowerCase();
    await withTenant(session.tenantId, async (tx) => {
      const { rowCount } = await tx.query(
        'UPDATE staff_permissions SET removed_at = now() WHERE staff_id = $1 AND permission_id = $2 AND removed_at IS NULL',
        [staff, ids[0]],
      );
      if (rowCount) await this.changed(tx, session, staff);
    });
  }

  /** C4 before anything is written. */
  private async confirm(session: Session, staffId: string): Promise<string> {
    if (!UUID.test(staffId)) throw ApiError.notFound();
    return (await this.credentials.confirmStaff(session.tenantId, staffId.toLowerCase())).staffId;
  }

  private changed(tx: Tx, session: Session, staffId: string): Promise<string> {
    return this.outbox.notice(tx, {
      tenantId: session.tenantId,
      eventType: 'auth.staffPermissions.changed',
      actorStaffId: session.staffId,
      payload: { staffId },
    });
  }
}
