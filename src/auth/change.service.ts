import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { withTenant } from '../database/db';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { DeliveryOutbox } from '../messaging/delivery-outbox';
import { writeNotice } from '../messaging/outbox';
import { hashSecret, verifyDummy, verifySecret } from '../crypto/password';
import { ApiError } from '../common/error.filter';
import type { Session } from '../common/guards/session.guard';
import type { EmailAddress, Secret } from '../common/sensitive';
import { type SecretBounds, checkSecretBounds, secretBounds } from './credentials';
import { type LockoutPolicy, isLocked, lockoutPolicy, recordFailure } from './lockout';
import { SessionsService, type TokenPair } from './sessions.service';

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
export interface ChangeRequest {
  readonly currentSecret: Secret;
  readonly newSecret: Secret;
  readonly email: EmailAddress;
}

export function cannotChange(): ApiError {
  return new ApiError(401, 'invalid-credentials', 'Invalid credentials');
}

@Injectable()
export class ChangeService {
  private readonly lockout: LockoutPolicy;
  private readonly secretBounds: SecretBounds;

  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutbox,
    private readonly sessions: SessionsService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.lockout = lockoutPolicy(config);
    this.secretBounds = secretBounds(config);
  }

  async change(session: Session, req: ChangeRequest): Promise<TokenPair> {
    checkSecretBounds(req.newSecret, this.secretBounds.min, this.secretBounds.max, 'newSecret');
    const t = session.tenantId;

    const credential = await withTenant(t, async (tx) => {
      const { rows } = await tx.query<{ id: string; password_hash: string | null; locked_until: Date | null }>(
        'SELECT id, password_hash, locked_until FROM credentials WHERE staff_id = $1 AND user_id = $2',
        [session.staffId, session.userId],
      );
      return rows[0];
    });
    const verifiable = credential?.password_hash && !isLocked(credential.locked_until) ? credential.password_hash : null;
    if (!credential || !verifiable) {
      await verifyDummy(req.currentSecret);
      throw cannotChange();
    }
    if (!(await verifySecret(req.currentSecret, verifiable))) {
      await withTenant(t, (tx) => recordFailure(tx, credential.id, this.lockout));
      throw cannotChange();
    }

    const person = await this.people.resolveLogin(t, req.email);
    if (!person.found || person.userId !== session.userId || person.staffId !== session.staffId) throw cannotChange();
    const gym = await this.organization.identity(t);
    if (!gym) throw new DependencyUnavailable('organization');

    const hash = await hashSecret(req.newSecret);
    return withTenant(t, async (tx) => {
      await tx.query(
        `UPDATE credentials
            SET password_hash = $2, password_changed_at = now(), failed_attempts = 0,
                locked_until = NULL, updated_at = now()
          WHERE id = $1`,
        [credential.id, hash],
      );
      const revoked = await tx.query<{ live: boolean }>(
        `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'SECRET_SET'
          WHERE staff_id = $1 AND revoked_at IS NULL
         RETURNING expires_at > now() AS live`,
        [session.staffId],
      );
      if (revoked.rows.some((r) => r.live)) {
        await writeNotice(tx, {
          tenantId: t,
          eventType: 'auth.session.revoked',
          actorStaffId: session.staffId,
          payload: { staffId: session.staffId, reason: 'SECRET_SET' },
        });
      }
      await writeNotice(tx, {
        tenantId: t,
        eventType: 'auth.secret.changed',
        actorStaffId: session.staffId,
        payload: { staffId: session.staffId, occasion: 'CHANGE' },
      });
      await this.deliveries.write(tx, {
        tenantId: t,
        type: 'PASSWORD_CHANGED',
        to: req.email,
        variables: { gymName: gym.name, changedAt: new Date().toISOString() },
      });
      // The caller stays signed in here; every other session stops renewing (R-015).
      return this.sessions.issue(tx, { tenantId: t, userId: session.userId, staffId: session.staffId });
    });
  }
}
