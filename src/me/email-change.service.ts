import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/errors/api-error';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import type { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import { OutboxCipher } from '../crypto/outbox-cipher.service';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { findLiveCapability, issueCapability, retireUsed } from '../secrets/capabilities';
import { revokeAllOf } from '../sessions/sessions.service';
import { Credential } from '../sign-in/entities/credential.entity';

/** Used, expired, superseded, or the address taken: one answer for all (R-911). */
function linkNotUsable(): ApiError {
  return new ApiError(410, 'link-not-usable', 'This link can no longer be used');
}

/**
 * Email change (013 R-911). Asking issues an EMAIL_CHANGE capability whose row
 * holds the new address sealed under the outbox key, sends the link to the new
 * address and a notice without link to the old one, and answers the same
 * whatever the address (FR-027). Following the link asks People to set it
 * (C36); then every session of the person ends. The old address signs in
 * until then; the new one after, since sign-in resolves the address in People.
 */
@Injectable()
export class EmailChangeService {
  private readonly ttlMs: number;

  constructor(
    private readonly db: TenantTransaction,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly cipher: OutboxCipher,
    config: ConfigService<AppConfig, true>,
  ) {
    this.ttlMs = config.get('EMAIL_CHANGE_TTL_HOURS', { infer: true }) * 3_600_000;
  }

  async request(session: ClientSession, newEmail: EmailAddress): Promise<void> {
    const { tenantId, clientId } = session;
    const client = await this.people.clientEmail(tenantId, clientId);
    if (!client.found) throw ApiError.notFound();
    const gym = await this.organization.identity(tenantId);
    if (!gym) throw new DependencyUnavailable('organization');

    await this.db.run(tenantId, async (em) => {
      // Access withdrawn while this access token still lives: nothing to change.
      const held = await em.findOneBy(Credential, { clientId });
      if (!held) return;
      const { capability, expiresAt } = await issueCapability(em, tenantId, held.id, 'EMAIL_CHANGE', this.ttlMs, (rowId) =>
        this.cipher.sealToBytes(newEmail.reveal(), rowId),
      );
      await this.deliveries.write(em, {
        tenantId,
        type: 'EMAIL_CHANGE_CONFIRMATION',
        to: newEmail,
        variables: { gymName: gym.name, gymSlug: gym.slug },
        capability,
        capabilityExpiresAt: expiresAt,
      });
      if (client.email) {
        await this.deliveries.write(em, { tenantId, type: 'EMAIL_CHANGE_NOTICE', to: new EmailAddress(client.email), variables: { gymName: gym.name } });
      }
    });
  }

  async confirm(tenantSlug: string, capability: Capability): Promise<void> {
    const tenant = await this.organization.bySlug(tenantSlug);
    if (!tenant) throw linkNotUsable();
    const t = tenant.tenantId;
    const live = await this.db.run(t, (em) => findLiveCapability(em, capability));
    if (!live || live.occasion !== 'EMAIL_CHANGE' || !live.clientId || !live.pendingEmail) throw linkNotUsable();
    const email = new EmailAddress(this.cipher.openBytes(live.pendingEmail, live.id));

    // People first, outside the transaction: a taken address is refused without naming who holds it.
    if (!(await this.people.setClientEmail(t, live.clientId, email))) throw linkNotUsable();

    await this.db.run(t, async (em) => {
      if (!(await retireUsed(em, live.id))) throw linkNotUsable();
      // Audit has the change from People (actor CLIENT); the sessions just end.
      await revokeAllOf(em, live, 'EMAIL_CHANGED');
    });
  }
}
