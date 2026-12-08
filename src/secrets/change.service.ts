import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { OutboxService } from '../messaging/outbox.service';
import { hashSecret, verifyDummy, verifySecret } from '../crypto/password';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import type { EmailAddress, Secret } from '../common/sensitive';
import { SessionsService } from '../sessions/sessions.service';
import type { TokenPair } from '../sessions/interfaces/token-pair.interface';
import { CredentialsService } from '../sign-in/credentials.service';
import { LockoutService } from '../sign-in/lockout.service';

/**
 * Self-service change (FR-018, research R-008, R-015).
 *
 * The caller proves they know the current secret; failures count toward the
 * same lockout as sign-in, so a stolen session cannot be used to guess it.
 * The address they give must resolve through C1 to the session's own person:
 * it is where the password-changed notice goes, and this service stores none.
 *
 * Then one transaction: the new hash, every refresh token of the caller
 * revoked, a fresh pair issued - so they stay signed in here and everywhere
 * else stops renewing - and the notices plus PASSWORD_CHANGED.
 *
 * It acts only on the session's own subject. No operation sets anyone else's
 * secret (FR-019).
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
      const rows = await em.query<{ id: string; password_hash: string | null; locked_until: Date | null }[]>(
        'SELECT id, password_hash, locked_until FROM credentials WHERE staff_id = $1 AND user_id = $2',
        [session.staffId, session.userId],
      );
      return rows[0];
    });
    const verifiable = credential?.password_hash && !this.lockout.isLocked(credential.locked_until) ? credential.password_hash : null;
    if (!credential || !verifiable) {
      await verifyDummy(req.currentSecret);
      throw cannotChange();
    }
    if (!(await verifySecret(req.currentSecret, verifiable))) {
      await this.db.run(t, (em) => this.lockout.recordFailure(em, credential.id));
      throw cannotChange();
    }

    const person = await this.people.resolveLogin(t, req.email);
    if (!person.found || person.userId !== session.userId || person.staffId !== session.staffId) throw cannotChange();
    const gym = await this.organization.identity(t);
    if (!gym) throw new DependencyUnavailable('organization');

    const hash = await hashSecret(req.newSecret);
    return this.db.run(t, async (em) => {
      await em.query(
        `UPDATE credentials
            SET password_hash = $2, password_changed_at = now(), failed_attempts = 0,
                locked_until = NULL, updated_at = now()
          WHERE id = $1`,
        [credential.id, hash],
      );
      const [revoked] = await em.query<[{ live: boolean }[], number]>(
        `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'SECRET_SET'
          WHERE staff_id = $1 AND revoked_at IS NULL
         RETURNING expires_at > now() AS live`,
        [session.staffId],
      );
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
      // The caller stays signed in here; every other session stops renewing (R-015).
      return this.sessions.issue(em, { tenantId: t, userId: session.userId, staffId: session.staffId });
    });
  }
}
