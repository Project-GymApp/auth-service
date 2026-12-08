import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In, IsNull, MoreThan } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import { CatalogService } from '../permissions/catalog.service';
import { Role } from './entities/role.entity';
import { RolePermission } from './entities/role-permission.entity';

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
 * Everything runs in a tenant transaction for the session's gym, so another gym's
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

type Change = 'CREATED' | 'RENAMED' | 'RECOMPOSED' | 'DEACTIVATED' | 'REACTIVATED';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function protectedRole(rule: string): ApiError {
  return new ApiError(409, 'protected-role', 'The owner-level role is protected', rule);
}

@Injectable()
export class RolesService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly catalog: CatalogService,
    private readonly outbox: OutboxService,
  ) {}

  async list(session: Session, limit: number, cursor?: string): Promise<{ items: RoleView[]; nextCursor: string | null }> {
    const after = cursor ? Buffer.from(cursor, 'base64url').toString() : null;
    if (after !== null && !UUID.test(after)) throw new ApiError(400, 'bad-request', 'Malformed request', undefined, ['cursor']);
    return this.db.run(session.tenantId, async (em) => {
      const rows = await em.find(Role, { where: after ? { id: MoreThan(after) } : {}, order: { id: 'ASC' }, take: limit + 1 });
      const page = rows.slice(0, limit);
      const items = await Promise.all(page.map((r) => this.view(em, r)));
      const nextCursor = rows.length > limit ? Buffer.from(page[page.length - 1].id).toString('base64url') : null;
      return { items, nextCursor };
    });
  }

  async get(session: Session, roleId: string): Promise<RoleView> {
    return this.db.run(session.tenantId, async (em) => this.view(em, await this.find(em, roleId)));
  }

  async create(session: Session, input: { name: string; description?: string | null; permissions: string[] }): Promise<RoleView> {
    const ids = await this.codesToIds(input.permissions);
    return this.db.run(session.tenantId, async (em) => {
      const id = randomUUID();
      await this.uniqueName(() => em.insert(Role, { id, tenantId: session.tenantId, name: input.name, description: input.description ?? null }));
      if (ids.length) {
        await em.insert(RolePermission, ids.map((permissionId) => ({ tenantId: session.tenantId, roleId: id, permissionId })));
      }
      const role = await this.find(em, id);
      await this.changed(em, session, role, 'CREATED');
      return this.view(em, role);
    });
  }

  /** Rename and/or describe. Allowed on the protected role (FR-055). */
  async update(session: Session, roleId: string, input: { name?: string; description?: string | null }): Promise<RoleView> {
    return this.db.run(session.tenantId, async (em) => {
      const role = await this.find(em, roleId, true);
      const renamed = input.name !== undefined && input.name !== role.name;
      role.name = input.name ?? role.name;
      if (input.description !== undefined) role.description = input.description;
      await this.uniqueName(() =>
        em.update(Role, { id: roleId }, { name: role.name, description: role.description, updatedAt: () => 'now()' }),
      );
      if (renamed) await this.changed(em, session, role, 'RENAMED');
      return this.view(em, role);
    });
  }

  async recompose(session: Session, roleId: string, codes: string[]): Promise<RoleView> {
    const wanted = await this.codesToIds(codes);
    return this.db.run(session.tenantId, async (em) => {
      const role = await this.find(em, roleId, true);
      if (role.protected) throw protectedRole('Its composition is the whole catalog and cannot be changed (FR-054).');

      const live = new Set((await this.composition(em, roleId)).map((r) => r.permissionId));
      const target = new Set(wanted);
      const additions = [...target].filter((id) => !live.has(id));
      const removals = [...live].filter((id) => !target.has(id));
      if (additions.length) {
        await em.insert(RolePermission, additions.map((permissionId) => ({ tenantId: session.tenantId, roleId, permissionId })));
      }
      if (removals.length) {
        await em.update(RolePermission, { roleId, removedAt: IsNull(), permissionId: In(removals) }, { removedAt: () => 'now()' });
      }
      if (additions.length || removals.length) await this.changed(em, session, role, 'RECOMPOSED');
      return this.view(em, role);
    });
  }

  async setStatus(session: Session, roleId: string, status: 'ACTIVE' | 'INACTIVE'): Promise<RoleView> {
    return this.db.run(session.tenantId, async (em) => {
      const role = await this.find(em, roleId, true);
      if (role.protected && status === 'INACTIVE') throw protectedRole('It cannot be deactivated (FR-054).');
      if (role.status === status) return this.view(em, role);
      await em.update(Role, { id: roleId }, { status, updatedAt: () => 'now()' });
      role.status = status;
      await this.changed(em, session, role, status === 'INACTIVE' ? 'DEACTIVATED' : 'REACTIVATED');
      return this.view(em, role);
    });
  }

  /** The role, or 404 - unknown and another gym's alike. `lock` takes the row for update. */
  async find(em: EntityManager, roleId: string, lock = false): Promise<Role> {
    if (!UUID.test(roleId)) throw ApiError.notFound();
    const role = await em.findOne(Role, { where: { id: roleId }, lock: lock ? { mode: 'pessimistic_write' } : undefined });
    if (!role) throw ApiError.notFound();
    return role;
  }

  async view(em: EntityManager, role: Role): Promise<RoleView> {
    const permissions = role.protected
      ? [...(await this.catalog.all())]
      : await this.catalog.codes((await this.composition(em, role.id)).map((r) => r.permissionId));
    return {
      roleId: role.id,
      name: role.name,
      description: role.description,
      protected: role.protected,
      status: role.status,
      permissions,
    };
  }

  /** The role's live composition rows. */
  private composition(em: EntityManager, roleId: string): Promise<RolePermission[]> {
    return em.find(RolePermission, { where: { roleId, removedAt: IsNull() } });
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

  private changed(em: EntityManager, session: Session, role: Role, change: Change): Promise<string> {
    return this.outbox.notice(em, {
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
