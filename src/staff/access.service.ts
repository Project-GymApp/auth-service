import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import type { AppConfig } from '../config/app-config';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import type { EmailAddress } from '../common/sensitive/email-address';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { issueCapability } from '../secrets/capabilities';
import { CredentialsService } from '../sign-in/credentials.service';
import { Credential } from '../sign-in/entities/credential.entity';

/**
 * Giving an employee access: the owner's own way to do what provisioning does
 * for the owner - a credential with no secret and an activation link by email.
 *
 * People is asked first, outside the transaction: the employee must be active
 * here and the address must be theirs. Then one transaction: credential kept or
 * created, a fresh capability superseding every earlier one, and the ACTIVATION
 * delivery request. The address and name go only into that encrypted request.
 */
@Injectable()
export class AccessService {
  private readonly activationTtlMs: number;

  constructor(
    private readonly db: TenantTransaction,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly credentials: CredentialsService,
    private readonly deliveries: DeliveryOutboxService,
    private readonly outbox: OutboxService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.activationTtlMs = config.get('ACTIVATION_TTL_HOURS', { infer: true }) * 3_600_000;
  }

  async give(session: Session, staffId: string, email: EmailAddress, displayName: string): Promise<void> {
    if (!isUUID(staffId, 'loose')) throw ApiError.notFound();
    const tenantId = session.tenantId;
    const staff = await this.credentials.confirmStaff(tenantId, staffId.toLowerCase());
    const person = await this.people.resolveLogin(tenantId, email);
    if (!person.found || person.staffId !== staff.staffId || person.userId !== staff.userId) {
      throw new ApiError(422, 'email-not-staffs', "The address is not this employee's", undefined, ['email']);
    }
    const gym = await this.organization.identity(tenantId);
    if (!gym) throw ApiError.notFound();

    await this.db.run(tenantId, async (em) => {
      const credential = await this.credentials.ensureCredential(em, staff);
      const held = await em.findOneByOrFail(Credential, { id: credential.id });
      // A client given a staff profile signs in with the password they have
      // and chooses the profile (013 FR-006). ponytail: no message tells them;
      // add a STAFF_PROFILE_ADDED type if gyms ask.
      if (held.passwordHash !== null && credential.linked) return;
      if (held.passwordHash !== null) {
        throw new ApiError(409, 'access-already-active', 'The employee already chose a password', 'They use recovery.');
      }

      const { capability, expiresAt } = await issueCapability(em, tenantId, credential.id, 'ACTIVATION', this.activationTtlMs);
      await this.deliveries.write(em, {
        tenantId,
        type: 'ACTIVATION',
        to: email,
        variables: { gymName: gym.name, gymSlug: gym.slug, staffDisplayName: displayName },
        capability,
        capabilityExpiresAt: expiresAt,
      });

      if (credential.created) {
        await this.outbox.notice(em, {
          tenantId,
          eventType: 'auth.credential.created',
          actorStaffId: session.staffId,
          payload: { staffId: staff.staffId },
        });
      }
    });
  }
}
