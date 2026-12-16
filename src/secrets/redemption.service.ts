import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/errors/api-error';
import { PasswordService } from '../crypto/password.service';
import type { Capability } from '../common/sensitive/capability';
import type { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import { CredentialsService } from '../sign-in/credentials.service';
import { revokeAllOf } from '../sessions/sessions.service';
import { Credential } from '../sign-in/entities/credential.entity';
import { findLiveCapability, retireUsed } from './capabilities';

/**
 * Setting a secret through a capability.
 *
 * The tenant comes from the short code in the link. The capability
 * must be live in that tenant, and the address given must resolve through
 * People to the capability's own person - a forwarded link alone is not enough, and
 * it is the address the password-changed notice goes to, since this service
 * stores none. Every such refusal is the same 401.
 *
 * Then one transaction: retire the capability as used (only if still live -
 * two concurrent redemptions yield one winner), set the hash, clear the lock,
 * revoke every refresh token, and write the notices and - unless this was
 * activation - the PASSWORD_CHANGED request.
 */
interface RedemptionRequest {
  readonly tenantSlug: string;
  readonly capability: Capability;
  readonly email: EmailAddress;
  readonly secret: Secret;
}

export function invalidCapability(): ApiError {
  return new ApiError(401, 'invalid-capability', 'Invalid or expired link');
}

@Injectable()
export class RedemptionService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly password: PasswordService,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly credentials: CredentialsService,
    private readonly outbox: OutboxService,
    private readonly metrics: Metrics,
  ) {}

  async redeem(req: RedemptionRequest): Promise<void> {
    let tenantId: string | undefined;
    try {
      this.credentials.checkSecretBounds(req.secret, 'secret');

      const tenant = await this.organization.bySlug(req.tenantSlug);
      if (!tenant) throw invalidCapability();
      tenantId = tenant.tenantId;
      setContextTenant(tenantId);
      const t = tenantId;

      const live = await this.db.run(t, (em) => findLiveCapability(em, req.capability));
      // An email-change link confirms an address; it never sets a password.
      if (!live || live.occasion === 'EMAIL_CHANGE') throw invalidCapability();

      // The credential is one person's; their address proves it is them, whichever profile they use.
      const person = await this.people.resolveLogin(t, req.email);
      if (!person.found || person.userId !== live.userId) throw invalidCapability();

      const gym = live.occasion === 'RECOVERY' ? await this.organization.identity(t) : null;
      if (live.occasion === 'RECOVERY' && !gym) throw new DependencyUnavailable('organization');

      // Hashing is the slow step; keep it outside the transaction.
      const hash = await this.password.hash(req.secret);

      await this.db.run(t, async (em) => {
        if (!(await retireUsed(em, live.id))) throw invalidCapability();

        // A secret set ends the run of failures and any lock with it.
        const { affected } = await em.update(Credential, { id: live.credentialId }, { passwordHash: hash, passwordChangedAt: () => 'now()', failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' });
        // Destroyed between the two transactions: the staff member was deactivated.
        if (affected !== 1) throw invalidCapability();

        const revoked = await revokeAllOf(em, live, 'SECRET_SET');
        if (live.staffId && revoked.some((r) => r.live)) {
          await this.outbox.notice(em, {
            tenantId: t,
            eventType: 'auth.session.revoked',
            actorStaffId: live.staffId,
            payload: { staffId: live.staffId, reason: 'SECRET_SET' },
          });
        }

        // Audit keeps the staff trail; a client's own password is theirs (013).
        if (live.staffId) {
          await this.outbox.notice(em, {
            tenantId: t,
            eventType: 'auth.secret.changed',
            actorStaffId: live.staffId,
            payload: { staffId: live.staffId, occasion: live.occasion },
          });
        }

        // Activation is the one exception: its own message already told them.
        if (live.occasion === 'RECOVERY') {
          await this.deliveries.write(em, {
            tenantId: t,
            type: 'PASSWORD_CHANGED',
            to: req.email,
            variables: { gymName: gym!.name, changedAt: new Date().toISOString() },
          });
        }
      });
      this.metrics.outcome(t, 'capability', 'redeemed');
    } catch (err) {
      const outcome =
        err instanceof DependencyUnavailable
          ? 'dependency_unavailable'
          : err instanceof ApiError && err.status === 422
            ? 'secret_out_of_bounds'
            : 'refused';
      this.metrics.outcome(tenantId, 'capability', outcome);
      throw err;
    }
  }
}
