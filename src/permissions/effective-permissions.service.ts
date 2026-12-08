import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CatalogService } from './catalog.service';

/**
 * What a staff member may do (data-model.md, *Effective permissions*):
 *
 *   the whole catalog, if they hold the protected role
 *   ∪ codes of live compositions of live assignments to ACTIVE roles
 *   ∪ live direct grants
 *
 * Resolved at sign-in and renewal only (FR-052), never stored. Runs inside
 * the caller's tenant transaction, so row-level security scopes every
 * table read here to that tenant. A deactivated role grants nothing, but its
 * assignments survive, so reactivating it restores them.
 */
@Injectable()
export class EffectivePermissionsService {
  constructor(private readonly catalog: CatalogService) {}

  async resolve(em: EntityManager, staffId: string): Promise<string[]> {
    // Hand-written: one statement answers both questions at every sign-in and
    // renewal, where the ORM would take four round trips.
    const rows = await em.query<{ owner: boolean; codes: string[] }[]>(
      `SELECT EXISTS (
                SELECT 1 FROM staff_roles sr
                  JOIN roles r ON r.tenant_id = sr.tenant_id AND r.id = sr.role_id
                 WHERE sr.staff_id = $1 AND sr.removed_at IS NULL AND r.protected AND r.status = 'ACTIVE'
              ) AS owner,
              ARRAY(
                SELECT p.code FROM staff_roles sr
                  JOIN roles r ON r.tenant_id = sr.tenant_id AND r.id = sr.role_id AND r.status = 'ACTIVE'
                  JOIN role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id AND rp.removed_at IS NULL
                  JOIN permissions p ON p.id = rp.permission_id
                 WHERE sr.staff_id = $1 AND sr.removed_at IS NULL
                UNION
                SELECT p.code FROM staff_permissions sp
                  JOIN permissions p ON p.id = sp.permission_id
                 WHERE sp.staff_id = $1 AND sp.removed_at IS NULL
              ) AS codes`,
      [staffId],
    );
    const { owner, codes } = rows[0];
    // The protected role has no composition rows; it is the catalog (R-012).
    const all = owner ? [...(await this.catalog.all()), ...codes] : codes;
    return [...new Set(all)].sort();
  }
}
