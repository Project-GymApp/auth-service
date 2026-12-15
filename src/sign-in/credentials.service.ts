import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { type EntityManager, IsNull } from 'typeorm';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/errors/api-error';
import type { Secret } from '../common/sensitive/secret';
import { Credential } from './entities/credential.entity';
import type { ConfirmedStaff } from './interfaces/confirmed-staff.interface';

/**
 * Credentials.
 *
 * A credential is created only for a staff member People has just confirmed
 * active in this tenant. `ConfirmedStaff` can only be obtained from
 * `confirmStaff()`, so creating one without the staff-active check does not compile.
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

  /** Staff-active. Unknown, inactive, or another gym's: one 404 for all three. */
  async confirmStaff(tenantId: string, staffId: string): Promise<ConfirmedStaff> {
    const staff = await this.people.staffActive(tenantId, staffId);
    if (!staff.found || !staff.active) throw ApiError.notFound();
    return { tenantId, staffId, userId: staff.userId } as ConfirmedStaff;
  }

  /**
   * Creates the credential, or keeps the one that exists. One per person per
   * tenant: a person who already signs in as a client gains the staff profile
   * on the credential they have (`linked`), and keeps their password.
   */
  async ensureCredential(em: EntityManager, staff: ConfirmedStaff): Promise<{ id: string; created: boolean; linked: boolean }> {
    const { raw } = await em
      .createQueryBuilder()
      .insert()
      .into(Credential)
      .values({ tenantId: staff.tenantId, userId: staff.userId, staffId: staff.staffId })
      .orIgnore()
      .returning('id')
      .execute();
    const inserted = raw as { id: string }[];
    if (inserted.length) return { id: inserted[0].id, created: true, linked: false };

    const { affected } = await em.update(Credential, { userId: staff.userId, staffId: IsNull() }, { staffId: staff.staffId, updatedAt: () => 'now()' });
    const existing = await em.findOne(Credential, { where: { staffId: staff.staffId } });
    // Nothing went in and nothing is held for this employee: the person already has a credential here as someone else.
    if (!existing) throw new Error('person already holds a credential in this gym');
    // People says this employee is someone else now. Never re-point a credential.
    if (existing.userId !== staff.userId) throw new Error('credential belongs to a different person');
    return { id: existing.id, created: false, linked: affected === 1 };
  }

  /** Length only, no composition rules. Counted in characters, not UTF-16 units. */
  checkSecretBounds(secret: Secret, field: string): void {
    const { min, max } = this.bounds;
    const length = [...secret.reveal()].length;
    if (length < min || length > max) {
      throw new ApiError(422, 'secret-out-of-bounds', 'Secret outside the accepted length', `Between ${min} and ${max} characters.`, [field]);
    }
  }
}
