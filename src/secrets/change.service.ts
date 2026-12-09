import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { PasswordService } from '../crypto/password.service';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import type { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import { revokeRefreshTokens, SessionsService } from '../sessions/sessions.service';
import { Credential } from '../sign-in/entities/credential.entity';
import type { TokenPair } from '../sessions/interfaces/token-pair.interface';
import { CredentialsService } from '../sign-in/credentials.service';
import { LockoutService } from '../sign-in/lockout.service';

/**
 * Self-service change.
 *
 * The caller proves they know the current secret; failures count toward the
 * same lockout as sign-in, so a stolen session cannot be used to guess it.
 * The address they give must resolve through People to the session's own person:
 * it is where the password-changed notice goes, and this service stores none.
 *
 * Then one transaction: the new hash, every refresh token of the caller
 * revoked, a fresh pair issued - so they stay signed in here and everywhere
 * else stops renewing - and the notices plus PASSWORD_CHANGED.
 *
 * It acts only on the session's own subject. No operation sets anyone else's
 * secret.
 */
interface ChangeRequest {
  readonly currentSecret: Secret;
  readonly newSecret: Secret;
  readonly email: EmailAddress;
}

export function cannotChange(): ApiError {
  return new ApiError(401, 'invalid-credentials', 'Invalid credentials');
}

@Injectable()
export class ChangeService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly password: PasswordService,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly sessions: SessionsService,
    private readonly credentials: CredentialsService,
    private readonly lockout: LockoutService,
    private readonly outbox: OutboxService,
  ) {}

  async change(session: Session, req: ChangeRequest): Promise<TokenPair> {
    this.credentials.checkSecretBounds(req.newSecret, 'newSecret');
    const t = session.tenantId;

    const credential = await this.db.run(t, async (em) => {
      return em.findOne(Credential, { where: { staffId: session.staffId, userId: session.userId } });
    });
    const verifiable = credential?.passwordHash && !this.lockout.isLocked(credential.lockedUntil) ? credential.passwordHash : null;
    if (!credential || !verifiable) {
      await this.password.verifyDecoy(req.currentSecret);
      throw cannotChange();
    }
    if (!(await this.password.verify(req.currentSecret, verifiable))) {
      await this.db.run(t, (em) => this.lockout.recordFailure(em, credential.id));
      throw cannotChange();
    }

    const person = await this.people.resolveLogin(t, req.email);
    if (!person.found || person.userId !== session.userId || person.staffId !== session.staffId) throw cannotChange();
    const gym = await this.organization.identity(t);
    if (!gym) throw new DependencyUnavailable('organization');

    const hash = await this.password.hash(req.newSecret);
    return this.db.run(t, async (em) => {
      // A secret set ends the run of failures and any lock with it.
      await em.update(Credential, { id: credential.id }, { passwordHash: hash, passwordChangedAt: () => 'now()', failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' });
      const revoked = await revokeRefreshTokens(em, { staffId: session.staffId }, 'SECRET_SET');
      if (revoked.some((r) => r.live)) {
        await this.outbox.notice(em, {
          tenantId: t,
          eventType: 'auth.session.revoked',
          actorStaffId: session.staffId,
          payload: { staffId: session.staffId, reason: 'SECRET_SET' },
        });
      }
      await this.outbox.notice(em, {
        tenantId: t,
        eventType: 'auth.secret.changed',
        actorStaffId: session.staffId,
        payload: { staffId: session.staffId, occasion: 'CHANGE' },
      });
      await this.deliveries.write(em, {
        tenantId: t,
        type: 'PASSWORD_CHANGED',
        to: req.email,
        variables: { gymName: gym.name, changedAt: new Date().toISOString() },
      });
      // The caller stays signed in here; every other session stops renewing.
      return this.sessions.issue(em, { tenantId: t, userId: session.userId, staffId: session.staffId });
    });
  }
}
