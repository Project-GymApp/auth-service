import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import type { Tx } from '../database/db';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/error.filter';
import type { Secret } from '../common/sensitive';
import type { ConfirmedStaff } from './interfaces/confirmed-staff.interface';

/**
 * Credentials (FR-002, FR-003, FR-060).
 *
 * A credential is created only for a staff member People has just confirmed
 * active in this tenant. `ConfirmedStaff` can only be obtained from
 * `confirmStaff()`, so creating one without the C4 check does not compile.
 */
@Injectable()
export class CredentialsService {
  private readonly bounds: { readonly min: number; readonly max: number };

  constructor(
    private readonly people: PeopleClient,
    config: ConfigService<AppConfig, true>,
  ) {
    this.bounds = { min: config.get('SECRET_MIN_LENGTH', { infer: true }), max: config.get('SECRET_MAX_LENGTH', { infer: true }) };
  }

  /** C4. Unknown, inactive, or another gym's: one 404 for all three (contracts, edge case). */
  async confirmStaff(tenantId: string, staffId: string): Promise<ConfirmedStaff> {
    const staff = await this.people.staffActive(tenantId, staffId);
    if (!staff.found || !staff.active) throw ApiError.notFound();
    return { tenantId, staffId, userId: staff.userId } as ConfirmedStaff;
  }

  /** Creates the credential, or keeps the one that exists. One per person per tenant. */
  async ensureCredential(tx: Tx, staff: ConfirmedStaff): Promise<{ id: string; created: boolean }> {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO credentials (tenant_id, user_id, staff_id) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, staff_id) DO NOTHING RETURNING id`,
      [staff.tenantId, staff.userId, staff.staffId],
    );
    if (inserted.rows.length) return { id: inserted.rows[0].id, created: true };

    const existing = await tx.query<{ id: string; user_id: string }>(
      'SELECT id, user_id FROM credentials WHERE staff_id = $1',
      [staff.staffId],
    );
    // People says this employee is someone else now. Never re-point a credential.
    if (existing.rows[0]?.user_id !== staff.userId) throw new Error('credential belongs to a different person');
    return { id: existing.rows[0].id, created: false };
  }

  /** FR-020: length only, no composition rules (research R-004). Counted in characters, not UTF-16 units. */
  checkSecretBounds(secret: Secret, field: string): void {
    const { min, max } = this.bounds;
    const length = [...secret.reveal()].length;
    if (length < min || length > max) {
      throw new ApiError(422, 'secret-out-of-bounds', 'Secret outside the accepted length', `Between ${min} and ${max} characters.`, [field]);
    }
  }
}
