import { Injectable } from '@nestjs/common';
import { withTenant, type Tx } from '../database/db';
import { OutboxService } from '../messaging/outbox.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';

/**
 * Roles and their composition (FR-045-FR-050, FR-053-FR-057, research R-010,
 * R-012).
 *
 * - A role belongs to one gym; its name is unique there, case-insensitively.
 * - Composition draws only on the catalog. A recomposition inserts additions
 *   and soft-removes removals, so what a role granted at any moment stays
 *   answerable. Nothing is deleted: roles are deactivated (Constitution VII).
 * - The protected owner-level role holds no composition rows - it is the whole
 *   catalog - and cannot be recomposed or deactivated. It can be renamed.
 * - Every mutation writes `auth.role.changed`.
 *
 * Everything runs inside withTenant() for the session's gym, so another gym's
 * role is simply not found: 404, never 403.
 */
export interface RoleView {
  readonly roleId: string;
  readonly name: string;
  readonly description: string | null;
  readonly protected: boolean;
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly permissions: string[];
}

interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  protected: boolean;
  status: 'ACTIVE' | 'INACTIVE';
}

type Change = 'CREATED' | 'RENAMED' | 'RECOMPOSED' | 'DEACTIVATED' | 'REACTIVATED';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function protectedRole(rule: string): ApiError {
  return new ApiError(409, 'protected-role', 'The owner-level role is protected', rule);
}

@Injectable()
export class RolesService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly outbox: OutboxService,
  ) {}

  async list(session: Session, limit: number, cursor?: string): Promise<{ items: RoleView[]; nextCursor: string | null }> {
    const after = cursor ? Buffer.from(cursor, 'base64url').toString() : null;
    if (after !== null && !UUID.test(after)) throw new ApiError(400, 'bad-request', 'Malformed request', undefined, ['cursor']);
    return withTenant(session.tenantId, async (tx) => {
      const { rows } = await tx.query<RoleRow>(
        `SELECT id, name, description, protected, status FROM roles
          WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`,
        [after, limit + 1],
      );
      const page = rows.slice(0, limit);
      const items = await Promise.all(page.map((r) => this.view(tx, r)));
      const nextCursor = rows.length > limit ? Buffer.from(page[page.length - 1].id).toString('base64url') : null;
      return { items, nextCursor };
    });
  }

  async get(session: Session, roleId: string): Promise<RoleView> {
    return withTenant(session.tenantId, async (tx) => this.view(tx, await this.find(tx, roleId)));
  }

  async create(session: Session, input: { name: string; description?: string | null; permissions: string[] }): Promise<RoleView> {
    const ids = await this.codesToIds(input.permissions);
    return withTenant(session.tenantId, async (tx) => {
      const { rows } = await this.uniqueName(() =>
        tx.query<RoleRow>(
          `INSERT INTO roles (tenant_id, name, description) VALUES ($1, $2, $3)
           RETURNING id, name, description, protected, status`,
          [session.tenantId, input.name, input.description ?? null],
        ),
      );
      for (const id of ids) {
        await tx.query('INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)', [
          session.tenantId,
          rows[0].id,
          id,
        ]);
      }
      await this.changed(tx, session, rows[0], 'CREATED');
      return this.view(tx, rows[0]);
    });
  }

  /** Rename and/or describe. Allowed on the protected role (FR-055). */
  async update(session: Session, roleId: string, input: { name?: string; description?: string | null }): Promise<RoleView> {
    return withTenant(session.tenantId, async (tx) => {
      const role = await this.find(tx, roleId, true);
      const name = input.name ?? role.name;
      const description = input.description === undefined ? role.description : input.description;
      const { rows } = await this.uniqueName(() =>
        tx.query<RoleRow>(
          `UPDATE roles SET name = $2, description = $3, updated_at = now() WHERE id = $1
           RETURNING id, name, description, protected, status`,
          [roleId, name, description],
        ),
      );
      if (name !== role.name) await this.changed(tx, session, rows[0], 'RENAMED');
      return this.view(tx, rows[0]);
    });
  }

  async recompose(session: Session, roleId: string, codes: string[]): Promise<RoleView> {
    const wanted = await this.codesToIds(codes);
    return withTenant(session.tenantId, async (tx) => {
      const role = await this.find(tx, roleId, true);
      if (role.protected) throw protectedRole('Its composition is the whole catalog and cannot be changed (FR-054).');

      const { rows } = await tx.query<{ permission_id: string }>(
        'SELECT permission_id FROM role_permissions WHERE role_id = $1 AND removed_at IS NULL',
        [roleId],
      );
      const live = new Set(rows.map((r) => r.permission_id));
      const target = new Set(wanted);
      const additions = [...target].filter((id) => !live.has(id));
      const removals = [...live].filter((id) => !target.has(id));
      for (const id of additions) {
        await tx.query('INSERT INTO role_permissions (tenant_id, role_id, permission_id) VALUES ($1, $2, $3)', [
          session.tenantId,
          roleId,
          id,
        ]);
      }
      if (removals.length) {
        await tx.query(
          `UPDATE role_permissions SET removed_at = now()
            WHERE role_id = $1 AND removed_at IS NULL AND permission_id = ANY($2::uuid[])`,
          [roleId, removals],
        );
      }
      if (additions.length || removals.length) await this.changed(tx, session, role, 'RECOMPOSED');
      return this.view(tx, role);
    });
  }

  async setStatus(session: Session, roleId: string, status: 'ACTIVE' | 'INACTIVE'): Promise<RoleView> {
    return withTenant(session.tenantId, async (tx) => {
      const role = await this.find(tx, roleId, true);
      if (role.protected && status === 'INACTIVE') throw protectedRole('It cannot be deactivated (FR-054).');
      if (role.status === status) return this.view(tx, role);
      const { rows } = await tx.query<RoleRow>(
        `UPDATE roles SET status = $2, updated_at = now() WHERE id = $1
         RETURNING id, name, description, protected, status`,
        [roleId, status],
      );
      await this.changed(tx, session, rows[0], status === 'INACTIVE' ? 'DEACTIVATED' : 'REACTIVATED');
      return this.view(tx, rows[0]);
    });
  }

  /** The role, or 404 - unknown and another gym's alike. `lock` takes the row for update. */
  async find(tx: Tx, roleId: string, lock = false): Promise<RoleRow> {
    if (!UUID.test(roleId)) throw ApiError.notFound();
    const { rows } = await tx.query<RoleRow>(
      `SELECT id, name, description, protected, status FROM roles WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [roleId],
    );
    if (!rows.length) throw ApiError.notFound();
    return rows[0];
  }

  async view(tx: Tx, role: RoleRow): Promise<RoleView> {
    let permissions: string[];
    if (role.protected) {
      permissions = [...(await this.catalog.all())];
    } else {
      const { rows } = await tx.query<{ code: string }>(
        `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
          WHERE rp.role_id = $1 AND rp.removed_at IS NULL ORDER BY p.code`,
        [role.id],
      );
      permissions = rows.map((r) => r.code);
    }
    return {
      roleId: role.id,
      name: role.name,
      description: role.description,
      protected: role.protected,
      status: role.status,
      permissions,
    };
  }

  private async codesToIds(codes: string[]): Promise<string[]> {
    const { ids, unknown } = await this.catalog.resolve([...new Set(codes)]);
    if (unknown.length) throw unknownPermission();
    return ids;
  }

  private async uniqueName<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if ((err as { code?: string; constraint?: string }).constraint === 'roles_name') {
        throw new ApiError(409, 'role-name-taken', 'A role with this name already exists in this gym', undefined, ['name']);
      }
      throw err;
    }
  }

  private changed(tx: Tx, session: Session, role: RoleRow, change: Change): Promise<string> {
    return this.outbox.notice(tx, {
      tenantId: session.tenantId,
      eventType: 'auth.role.changed',
      actorStaffId: session.staffId,
      payload: { roleId: role.id, roleName: role.name, change },
    });
  }
}

export function unknownPermission(): ApiError {
  return new ApiError(422, 'unknown-permission', 'Not a permission in the catalog', undefined, ['permissions']);
}
