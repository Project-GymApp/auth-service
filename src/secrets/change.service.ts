import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { PasswordService } from '../crypto/password.service';
import { ApiError } from '../common/errors/api-error';
import type { SessionSubject } from '../sessions/interfaces/session-subject.interface';
import type { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import { revokeAllOf, SessionsService } from '../sessions/sessions.service';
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

  async change(session: SessionSubject, req: ChangeRequest): Promise<TokenPair> {
    this.credentials.checkSecretBounds(req.newSecret, 'newSecret');
    const t = session.tenantId;
    const staffId = 'staffId' in session ? session.staffId : null;
    const profile = staffId ? { staffId } : { clientId: (session as { clientId: string }).clientId };

    const credential = await this.db.run(t, async (em) => {
      return em.findOne(Credential, { where: { ...profile, userId: session.userId } });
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
    const sameProfile = staffId ? person.found && person.staffId === staffId : person.found && person.clientId === profile.clientId;
    if (!person.found || person.userId !== session.userId || !sameProfile) throw cannotChange();
    const gym = await this.organization.identity(t);
    if (!gym) throw new DependencyUnavailable('organization');

    const hash = await this.password.hash(req.newSecret);
    return this.db.run(t, async (em) => {
      // A secret set ends the run of failures and any lock with it.
      await em.update(Credential, { id: credential.id }, { passwordHash: hash, passwordChangedAt: () => 'now()', failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' });
      const revoked = await revokeAllOf(em, credential, 'SECRET_SET');
      // Audit keeps the staff trail; a client's own password is theirs (013).
      if (staffId && revoked.some((r) => r.live)) {
        await this.outbox.notice(em, {
          tenantId: t,
          eventType: 'auth.session.revoked',
          actorStaffId: staffId,
          payload: { staffId, reason: 'SECRET_SET' },
        });
      }
      if (staffId) {
        await this.outbox.notice(em, {
          tenantId: t,
          eventType: 'auth.secret.changed',
          actorStaffId: staffId,
          payload: { staffId, occasion: 'CHANGE' },
        });
      }
      await this.deliveries.write(em, {
        tenantId: t,
        type: 'PASSWORD_CHANGED',
        to: req.email,
        variables: { gymName: gym.name, changedAt: new Date().toISOString() },
      });
      // The caller stays signed in here; every other session stops renewing.
      return this.sessions.issue(em, session);
    });
  }
}
