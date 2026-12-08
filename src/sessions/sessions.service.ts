import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { type EntityManager, IsNull } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { SessionTokens } from '../crypto/session-token.service';
import { newRefreshToken, sha256, splitTenant } from '../crypto/tokens';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/error.filter';
import type { RefreshToken } from '../common/sensitive';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';
import { Credential } from '../sign-in/entities/credential.entity';
import { RefreshTokenRecord } from './entities/refresh-token.entity';
import type { TokenPair } from './interfaces/token-pair.interface';

/**
 * Sessions: issuance, renewal and sign-out (FR-030-FR-038, research R-007).
 *
 * A refresh token is stored as its SHA-256 and carries its tenant as a
 * prefix, so renewal can scope its lookup under row-level security before
 * any session exists (R-003). Its 12 hours run from sign-in: a successor
 * inherits its predecessor's expiry, so renewal cannot outlast the shift.
 */
interface SessionSubject {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
}

export function cannotRenew(): ApiError {
  return new ApiError(401, 'invalid-refresh-token', 'Session cannot be renewed');
}

/**
 * Revokes every unrevoked refresh token `by` selects - `{}` selects the whole
 * tenant the transaction is scoped to. Each row says whether
 * it had not yet expired: only those were live sessions, worth a notice.
 * `live` is the database's clock, as everywhere expiry is judged.
 */
export async function revokeRefreshTokens(
  em: EntityManager,
  by: { staffId: string } | { tokenHash: Buffer } | Record<string, never>,
  reason: NonNullable<RefreshTokenRecord['revokedReason']>,
): Promise<Array<{ staffId: string; live: boolean }>> {
  const { raw } = await em
    .createQueryBuilder()
    .update(RefreshTokenRecord)
    .set({ revokedAt: () => 'now()', revokedReason: reason })
    .where({ ...by, revokedAt: IsNull() })
    .returning('staff_id AS "staffId", expires_at > now() AS live')
    .execute();
  return raw as Array<{ staffId: string; live: boolean }>;
}

@Injectable()
export class SessionsService {
  private readonly lifetimes: { accessSeconds: number; refreshHours: number };

  constructor(
    private readonly db: TenantTransaction,
    private readonly tokens: SessionTokens,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly permissions: EffectivePermissionsService,
    private readonly outbox: OutboxService,
    private readonly metrics: Metrics,
    config: ConfigService<AppConfig, true>,
  ) {
    this.lifetimes = {
      accessSeconds: config.get('ACCESS_TOKEN_TTL_SECONDS', { infer: true }),
      refreshHours: config.get('REFRESH_TOKEN_TTL_HOURS', { infer: true }),
    };
  }

  /**
   * Inside the caller's transaction: resolve permissions, store a refresh
   * token expiring at `expiresAt` (new: now + shift; rotated: inherited), and
   * sign the access token. Permissions are resolved here and only here and at
   * renewal (FR-052).
   */
  async issue(em: EntityManager, subject: SessionSubject, expiresAt?: Date): Promise<TokenPair> {
    const perms = await this.permissions.resolve(em, subject.staffId);
    const refreshToken = newRefreshToken(subject.tenantId);
    await em.insert(RefreshTokenRecord, {
      tenantId: subject.tenantId,
      staffId: subject.staffId,
      tokenHash: sha256(refreshToken),
      expiresAt: expiresAt ?? new Date(Date.now() + this.lifetimes.refreshHours * 3_600_000),
    });
    const accessToken = await this.tokens.issue({ ...subject, perms });
    return { accessToken, refreshToken, expiresIn: this.lifetimes.accessSeconds };
  }

  /**
   * Renewal: find, check People and Organization BEFORE rotating - an outage
   * must not consume the person's token - then rotate under a row lock, the
   * token re-checked once the lock is held, so concurrent renewals of one
   * token yield exactly one winner.
   */
  async renew(token: RefreshToken): Promise<TokenPair> {
    const tenantId = splitTenant(token);
    try {
      if (!tenantId) throw cannotRenew();
      setContextTenant(tenantId);

      const found = await this.db.run(tenantId, async (em) => {
        return em
          .createQueryBuilder(RefreshTokenRecord, 't')
          .leftJoin(Credential, 'c', 'c.tenantId = t.tenantId AND c.staffId = t.staffId')
          .select('t.id', 'id')
          .addSelect('t.staffId', 'staffId')
          .addSelect('c.userId', 'userId')
          .where('t.tokenHash = :hash AND t.revokedAt IS NULL AND t.expiresAt > now()', { hash: sha256(token) })
          .getRawOne<{ id: string; staffId: string; userId: string | null }>();
      });
      // No credential left means the employee was deactivated.
      if (!found?.userId) throw cannotRenew();
      const userId = found.userId;

      let staff, tenant;
      try {
        [staff, tenant] = await Promise.all([
          this.people.staffActive(tenantId, found.staffId),
          this.organization.status(tenantId),
        ]);
      } catch (err) {
        // Fail closed (FR-028), and leave the token for when they return.
        if (err instanceof DependencyUnavailable) throw Object.assign(cannotRenew(), { dependency: true });
        throw err;
      }
      if (!staff.found || !staff.active || !tenant?.usable) throw cannotRenew();

      const pair = await this.db.run(tenantId, async (em) => {
        // A concurrent renewal holding the lock rotates first; this one then finds nothing.
        const live = await em
          .createQueryBuilder(RefreshTokenRecord, 't')
          .where('t.id = :id AND t.revokedAt IS NULL AND t.expiresAt > now()', { id: found.id })
          .setLock('pessimistic_write')
          .getOne();
        if (!live) throw cannotRenew();
        await em.update(RefreshTokenRecord, { id: live.id }, { revokedAt: () => 'now()', revokedReason: 'ROTATED' });
        return this.issue(em, { tenantId, userId, staffId: live.staffId }, live.expiresAt);
      });
      this.metrics.outcome(tenantId, 'renewal', 'renewed');
      return pair;
    } catch (err) {
      const outcome = (err as { dependency?: boolean }).dependency ? 'dependency_unavailable' : 'refused';
      this.metrics.outcome(tenantId, 'renewal', outcome);
      throw err;
    }
  }

  /**
   * Sign-out retires the presented token (FR-037). The answer is the same
   * whether or not it was live; the notice is written only when it was.
   */
  async signOut(token: RefreshToken): Promise<void> {
    const tenantId = splitTenant(token);
    if (!tenantId) return;
    setContextTenant(tenantId);
    await this.db.run(tenantId, async (em) => {
      const [revoked] = await revokeRefreshTokens(em, { tokenHash: sha256(token) }, 'SIGNED_OUT');
      if (revoked?.live) {
        await this.outbox.notice(em, {
          tenantId,
          eventType: 'auth.session.revoked',
          actorStaffId: revoked.staffId,
          payload: { staffId: revoked.staffId, reason: 'SIGNED_OUT' },
        });
      }
    });
  }
}
