import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/errors/api-error';
import { EmailAddress } from '../common/sensitive/email-address';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { issueCapability } from '../secrets/capabilities';
import { revokeRefreshTokens } from '../sessions/sessions.service';
import { Credential } from '../sign-in/entities/credential.entity';
import type { AccessPlan } from './interfaces/access-plan.interface';
import type { PortalAccess } from './interfaces/portal-access.interface';

@Injectable()
export class ClientAccessService {
  private readonly activationTtlMs: number;

  constructor(
    private readonly db: TenantTransaction,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly outbox: OutboxService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.activationTtlMs = config.get('ACTIVATION_TTL_HOURS', { infer: true }) * 3_600_000;
  }

  async state(tenantId: string, clientId: string): Promise<PortalAccess> {
    if (!isUUID(clientId, 'loose')) throw ApiError.notFound();
    const client = await this.people.clientEmail(tenantId, clientId.toLowerCase());
    if (!client.found) throw ApiError.notFound();
    const held = await this.db.run(tenantId, (em) => em.findOneBy(Credential, { clientId: clientId.toLowerCase() }));
    if (!held) return { state: 'NONE', since: null, lastSignInAt: null };
    return { state: held.passwordHash === null ? 'PENDING' : 'ACTIVE', since: held.clientAccessGivenAt, lastSignInAt: held.lastLoginAt };
  }

  async give(tenantId: string, clientId: string, actorStaffId: string): Promise<void> {
    if (!isUUID(clientId, 'loose')) throw ApiError.notFound();
    const plan = await this.plan(tenantId, clientId.toLowerCase(), false);
    await this.db.run(tenantId, (em) => this.apply(em, plan!, actorStaffId, false));
  }

  async plan(tenantId: string, clientId: string, automatic: boolean): Promise<AccessPlan | null> {
    const client = await this.people.clientEmail(tenantId, clientId);
    if (!client.found || client.status !== 'ACTIVE') {
      if (automatic) return null;
      throw ApiError.notFound();
    }
    if (!client.email) {
      if (automatic) return null;
      throw new ApiError(422, 'client-has-no-email', 'The client has no email address');
    }
    const gym = await this.organization.identity(tenantId);
    if (!gym) throw automatic ? new Error('gym identity unavailable') : ApiError.notFound();
    return {
      tenantId,
      clientId,
      userId: client.userId,
      email: new EmailAddress(client.email),
      displayName: client.displayName,
      gymName: gym.name,
      gymSlug: gym.slug,
    };
  }

  async apply(em: EntityManager, plan: AccessPlan, actorStaffId: string | null, automatic: boolean): Promise<void> {
    const { tenantId, clientId } = plan;
    const variables = { gymName: plan.gymName, gymSlug: plan.gymSlug, clientDisplayName: plan.displayName };
    let held = await em.findOneBy(Credential, { userId: plan.userId });

    if (held?.clientId) {
      if (automatic) return;
      if (held.passwordHash !== null) {
        throw new ApiError(409, 'access-already-active', 'The client already chose a password', 'They use recovery.');
      }
    } else if (held) {
      await em.update(Credential, { id: held.id }, { clientId, clientAccessGivenAt: () => 'now()', updatedAt: () => 'now()' });
      await this.given(em, tenantId, clientId, actorStaffId);
      if (held.passwordHash !== null) {
        await this.deliveries.write(em, { tenantId, type: 'CLIENT_PROFILE_ADDED', to: plan.email, variables });
        return;
      }
    } else {
      await em.insert(Credential, { tenantId, userId: plan.userId, clientId, clientAccessGivenAt: () => 'now()' });
      held = await em.findOneByOrFail(Credential, { userId: plan.userId });
      await this.given(em, tenantId, clientId, actorStaffId);
    }

    const { capability, expiresAt } = await issueCapability(em, tenantId, held.id, 'ACTIVATION', this.activationTtlMs);
    await this.deliveries.write(em, {
      tenantId,
      type: 'CLIENT_ACTIVATION',
      to: plan.email,
      variables,
      capability,
      capabilityExpiresAt: expiresAt,
    });
  }

  async withdrawByStaff(tenantId: string, clientId: string, actorStaffId: string): Promise<void> {
    if (!isUUID(clientId, 'loose')) throw ApiError.notFound();
    await this.db.run(tenantId, (em) => this.withdraw(em, tenantId, clientId.toLowerCase(), actorStaffId, 'ACCESS_WITHDRAWN'));
  }

  async withdraw(em: EntityManager, tenantId: string, clientId: string, actorStaffId: string | null, reason: 'ACCESS_WITHDRAWN' | 'CLIENT_DEACTIVATED'): Promise<void> {
    await revokeRefreshTokens(em, { clientId }, reason);
    const held = await em.findOneBy(Credential, { clientId });
    if (!held) return;
    if (held.staffId) {
      await em.update(Credential, { id: held.id }, { clientId: null, clientAccessGivenAt: null, updatedAt: () => 'now()' });
    } else {
      await em.delete(Credential, { id: held.id });
    }
    await this.outbox.notice(em, { tenantId, eventType: 'auth.clientAccess.withdrawn', actorStaffId, payload: { clientId, reason } });
  }

  private given(em: EntityManager, tenantId: string, clientId: string, actorStaffId: string | null) {
    return this.outbox.notice(em, { tenantId, eventType: 'auth.clientAccess.given', actorStaffId, payload: { clientId } });
  }
}
