import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OrganizationClient } from '../clients/organization.client';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { ApiError } from '../common/error.filter';
import type { EmailAddress } from '../common/sensitive';
import { issueCapability } from '../secrets/capabilities';
import { Role } from '../roles/entities/role.entity';
import { StaffRole } from '../staff/entities/staff-role.entity';
import { CredentialsService } from '../sign-in/credentials.service';

/**
 * Provisioning step 4 (FR-053, FR-058-FR-061, 001 FR-215).
 *
 * People (C4) and Organization (C18) are asked first, outside any
 * transaction. Then one transaction: credential, protected role, assignment -
 * each created or kept - a fresh activation capability that supersedes any
 * earlier one, and the ACTIVATION delivery request. A retry with the same
 * inputs reaches the same state with no duplicates and no error (FR-059).
 *
 * The credential has no secret; none is accepted or returned (FR-011). The
 * address and display name go only into the encrypted delivery request.
 */
export const PROTECTED_ROLE_NAME = 'Dueño';

interface OwnerRequest {
  readonly tenantId: string;
  readonly staffId: string;
  readonly email: EmailAddress;
  readonly displayName: string;
}

interface Provisioned {
  readonly credentialId: string;
  readonly roleId: string;
  readonly activationExpiresAt: Date;
}

@Injectable()
export class ProvisioningService {
  private readonly activationTtlMs: number;

  constructor(
    private readonly db: TenantTransaction,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.activationTtlMs = config.get('ACTIVATION_TTL_HOURS', { infer: true }) * 3_600_000;
  }

  async provisionOwner(req: OwnerRequest): Promise<Provisioned> {
    const staff = await this.credentials.confirmStaff(req.tenantId, req.staffId);
    const gym = await this.organization.identity(req.tenantId);
    if (!gym) throw ApiError.notFound();

    return this.db.run(req.tenantId, async (em) => {
      const credential = await this.credentials.ensureCredential(em, staff);

      // The arbiter is the one-per-tenant index, so a retry keeps the existing
      // role even if the gym has since renamed it (FR-055).
      await em.createQueryBuilder().insert().into(Role).values({ tenantId: req.tenantId, name: PROTECTED_ROLE_NAME, protected: true }).orIgnore().execute();
      const role = await em.findOne(Role, { select: { id: true }, where: { protected: true } });
      // Nothing went in and there is no protected role: an ordinary role already holds the name.
      if (!role) throw new Error('protected role name already taken by another role');
      const roleId = role.id;

      await em.createQueryBuilder().insert().into(StaffRole).values({ tenantId: req.tenantId, staffId: staff.staffId, roleId }).orIgnore().execute();

      const { capability, expiresAt } = await issueCapability(
        em,
        req.tenantId,
        credential.id,
        'ACTIVATION',
        this.activationTtlMs,
      );

      await this.deliveries.write(em, {
        tenantId: req.tenantId,
        type: 'ACTIVATION',
        to: req.email,
        variables: { gymName: gym.name, gymSlug: gym.slug, staffDisplayName: req.displayName },
        capability,
        capabilityExpiresAt: expiresAt,
      });

      if (credential.created) {
        await this.outbox.notice(em, {
          tenantId: req.tenantId,
          eventType: 'auth.credential.created',
          actorStaffId: null,
          payload: { staffId: staff.staffId },
        });
      }

      return { credentialId: credential.id, roleId, activationExpiresAt: expiresAt };
    });
  }
}
