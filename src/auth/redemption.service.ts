import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { withTenant } from '../database/db';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { DeliveryOutbox } from '../messaging/delivery-outbox';
import { writeNotice } from '../messaging/outbox';
import { Metrics } from '../observability/metrics';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/error.filter';
import { hashSecret } from '../crypto/password';
import type { Capability, EmailAddress, Secret } from '../common/sensitive';
import { type SecretBounds, checkSecretBounds, secretBounds } from './credentials';
import { findLiveCapability, retireUsed } from './capabilities';

/**
 * Setting a secret through a capability (FR-009, FR-017, FR-018a, research R-008).
 *
 * The tenant comes from the short code in the link (R-003). The capability
 * must be live in that tenant, and the address given must resolve through C1
 * to the capability's own person - a forwarded link alone is not enough, and
 * it is the address the password-changed notice goes to, since this service
 * stores none. Every such refusal is the same 401.
 *
 * Then one transaction: retire the capability as used (only if still live -
 * two concurrent redemptions yield one winner), set the hash, clear the lock,
 * revoke every refresh token, and write the notices and - unless this was
 * activation - the PASSWORD_CHANGED request.
 */
export interface RedemptionRequest {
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
  private readonly secretBounds: SecretBounds;

  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutbox,
    private readonly metrics: Metrics,
    config: ConfigService<AppConfig, true>,
  ) {
    this.secretBounds = secretBounds(config);
  }

  async redeem(req: RedemptionRequest): Promise<void> {
    let tenantId: string | undefined;
    try {
      checkSecretBounds(req.secret, this.secretBounds.min, this.secretBounds.max, 'secret');

      const tenant = await this.organization.bySlug(req.tenantSlug);
      if (!tenant) throw invalidCapability();
      tenantId = tenant.tenantId;
      setContextTenant(tenantId);
      const t = tenantId;

      const live = await withTenant(t, (tx) => findLiveCapability(tx, req.capability));
      if (!live) throw invalidCapability();

      const person = await this.people.resolveLogin(t, req.email);
      if (!person.found || person.userId !== live.userId || person.staffId !== live.staffId) throw invalidCapability();

      const gym = live.occasion === 'RECOVERY' ? await this.organization.identity(t) : null;
      if (live.occasion === 'RECOVERY' && !gym) throw new DependencyUnavailable('organization');

      // Hashing is the slow step; keep it outside the transaction.
      const hash = await hashSecret(req.secret);

      await withTenant(t, async (tx) => {
        if (!(await retireUsed(tx, live.id))) throw invalidCapability();

        const updated = await tx.query(
          `UPDATE credentials
              SET password_hash = $2, password_changed_at = now(), failed_attempts = 0,
                  locked_until = NULL, updated_at = now()
            WHERE id = $1`,
          [live.credentialId, hash],
        );
        // Destroyed between the two transactions: the staff member was deactivated.
        if (updated.rowCount !== 1) throw invalidCapability();

        const revoked = await tx.query<{ live: boolean }>(
          `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'SECRET_SET'
            WHERE staff_id = $1 AND revoked_at IS NULL
           RETURNING expires_at > now() AS live`,
          [live.staffId],
        );
        if (revoked.rows.some((r) => r.live)) {
          await writeNotice(tx, {
            tenantId: t,
            eventType: 'auth.session.revoked',
            actorStaffId: live.staffId,
            payload: { staffId: live.staffId, reason: 'SECRET_SET' },
          });
        }

        await writeNotice(tx, {
          tenantId: t,
          eventType: 'auth.secret.changed',
          actorStaffId: live.staffId,
          payload: { staffId: live.staffId, occasion: live.occasion },
        });

        // Activation is the one exception: its own message already told them (FR-018a).
        if (live.occasion === 'RECOVERY') {
          await this.deliveries.write(tx, {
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
