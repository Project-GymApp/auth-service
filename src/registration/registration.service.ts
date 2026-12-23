import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import type { ConfirmedRegistration, OpenedRegistration } from '../clients/interfaces/registration.interface';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { ApiError } from '../common/errors/api-error';
import type { Capability } from '../common/sensitive/capability';
import type { Secret } from '../common/sensitive/secret';
import { PasswordService } from '../crypto/password.service';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { setContextTenant } from '../observability/correlation';
import { Metrics } from '../observability/metrics';
import { supersedeLive } from '../secrets/capabilities';
import { invalidCapability } from '../secrets/redemption.service';
import { CredentialsService } from '../sign-in/credentials.service';
import { Credential } from '../sign-in/entities/credential.entity';
import type { NextStep, RegistrationConfirmed, RegistrationState } from './interfaces/registration.interface';

@Injectable()
export class RegistrationService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly password: PasswordService,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
    private readonly metrics: Metrics,
  ) {}

  state(tenantSlug: string, link: Capability): Promise<RegistrationState> {
    return this.measured(tenantSlug, 'opened', async (tenantId) => {
      const opened = await this.people.registration(tenantId, link);
      if (!opened) throw invalidCapability();
      const { firstName, lastName, email } = opened;
      return { next: await this.next(tenantId, opened), firstName, lastName, email };
    });
  }

  confirm(tenantSlug: string, link: Capability, secret: Secret): Promise<RegistrationConfirmed> {
    return this.measured(tenantSlug, 'confirmed', async (tenantId) => {
      const opened = await this.people.registration(tenantId, link);
      const next = opened ? await this.next(tenantId, opened) : null;
      if (next === 'ENTER') throw invalidCapability();
      if (next === 'CHOOSE_PASSWORD') this.credentials.checkSecretBounds(secret, 'secret');

      const confirmed = await this.people.confirmRegistration(tenantId, link);
      if (!confirmed) throw invalidCapability();
      await this.giveAccess(tenantId, confirmed, secret);
      return {
        email: confirmed.email,
        ...(confirmed.planId ? { planId: confirmed.planId } : {}),
        ...(confirmed.branchId ? { branchId: confirmed.branchId } : {}),
      };
    });
  }

  private async next(tenantId: string, { userId }: OpenedRegistration): Promise<NextStep> {
    const held = userId ? await this.db.run(tenantId, (em) => em.findOneBy(Credential, { userId })) : null;
    if (!held?.passwordHash) return 'CHOOSE_PASSWORD';
    return held.clientId ? 'ENTER' : 'CONFIRM';
  }

  private async giveAccess(tenantId: string, { userId, clientId }: ConfirmedRegistration, secret: Secret): Promise<void> {
    const before = await this.db.run(tenantId, (em) => em.findOneBy(Credential, { userId }));
    let hash: string | null = null;
    if (!before?.passwordHash) {
      this.credentials.checkSecretBounds(secret, 'secret');
      hash = await this.password.hash(secret);
    }
    await this.db.run(tenantId, async (em) => {
      const held = await this.ownCredential(em, tenantId, userId, clientId);
      if (held.passwordHash && held.clientId && !held.isNew) throw invalidCapability();
      if (!held.passwordHash) {
        if (!hash) throw new DependencyUnavailable('credential');
        await em.update(Credential, { id: held.id }, { passwordHash: hash, passwordChangedAt: () => 'now()', failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' });
        await supersedeLive(em, held.id);
      }
      if (!held.clientId) {
        await em.update(Credential, { id: held.id }, { clientId, clientAccessGivenAt: () => 'now()', updatedAt: () => 'now()' });
      }
      if (held.isNew || !held.clientId) {
        await this.outbox.notice(em, { tenantId, eventType: 'auth.clientAccess.given', actorStaffId: null, payload: { clientId } });
      }
      if (!held.passwordHash && held.staffId) {
        await this.outbox.notice(em, {
          tenantId,
          eventType: 'auth.secret.changed',
          actorStaffId: held.staffId,
          payload: { staffId: held.staffId, occasion: 'ACTIVATION' },
        });
      }
    });
  }

  private async ownCredential(em: EntityManager, tenantId: string, userId: string, clientId: string): Promise<Credential & { isNew: boolean }> {
    const { raw } = await em
      .createQueryBuilder()
      .insert()
      .into(Credential)
      .values({ tenantId, userId, clientId, clientAccessGivenAt: () => 'now()' })
      .orIgnore()
      .returning('id')
      .execute();
    const held = await em.findOneOrFail(Credential, { where: { userId }, lock: { mode: 'pessimistic_write' } });
    return { ...held, isNew: (raw as unknown[]).length > 0 };
  }

  private async measured<T>(tenantSlug: string, done: string, act: (tenantId: string) => Promise<T>): Promise<T> {
    let tenantId: string | undefined;
    try {
      const tenant = await this.organization.bySlug(tenantSlug);
      if (!tenant?.usable) throw invalidCapability();
      tenantId = tenant.tenantId;
      setContextTenant(tenantId);
      const answer = await act(tenantId);
      this.metrics.outcome(tenantId, 'registration', done);
      return answer;
    } catch (err) {
      const outcome =
        err instanceof DependencyUnavailable
          ? 'dependency_unavailable'
          : err instanceof ApiError && err.status === 422
            ? 'secret_out_of_bounds'
            : 'refused';
      this.metrics.outcome(tenantId, 'registration', outcome);
      throw err;
    }
  }
}
