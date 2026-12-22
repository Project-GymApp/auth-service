import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { type EntityManager, type FindOperator, IsNull } from 'typeorm';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { SessionTokens } from '../crypto/session-token.service';
import { newRefreshToken, sha256, splitTenant } from '../crypto/tokens';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/errors/api-error';
import type { RefreshToken } from '../common/sensitive/refresh-token';
import { EffectivePermissionsService } from '../permissions/effective-permissions.service';
import { Credential } from '../sign-in/entities/credential.entity';
import { RefreshTokenRecord } from './entities/refresh-token.entity';
import type { SessionSubject } from './interfaces/session-subject.interface';
import type { TokenPair } from './interfaces/token-pair.interface';

/**
 * Sessions: issuance, renewal and sign-out.
 *
 * A refresh token is stored as its SHA-256 and carries its tenant as a
 * prefix, so renewal can scope its lookup under row-level security before
 * any session exists. A staff session's 12 hours run from sign-in: a successor
 * inherits its predecessor's expiry, so renewal cannot outlast the shift. A
 * client session's window slides instead: each renewal starts a fresh 30 days,
 * so a client who uses the portal stays in (013 R-906).
 */

export function cannotRenew(): ApiError {
  return new ApiError(401, 'invalid-refresh-token', 'Session cannot be renewed');
}

/**
 * Revokes every unrevoked refresh token `by` selects, within the tenant the
 * transaction is scoped to. Each row says whether it had not yet expired: only those were live sessions, worth a notice.
 * `live` is the database's clock, as everywhere expiry is judged.
 */
export async function revokeRefreshTokens(
  em: EntityManager,
  by: { staffId: string } | { clientId: string } | { tokenHash: Buffer } | { issuedAt: FindOperator<Date> },
  reason: NonNullable<RefreshTokenRecord['revokedReason']>,
): Promise<Array<{ staffId: string | null; clientId: string | null; live: boolean }>> {
  const { raw } = await em
    .createQueryBuilder()
    .update(RefreshTokenRecord)
    .set({ revokedAt: () => 'now()', revokedReason: reason })
    .where({ ...by, revokedAt: IsNull() })
    .returning('staff_id AS "staffId", client_id AS "clientId", expires_at > now() AS live')
    .execute();
  return raw as Array<{ staffId: string | null; clientId: string | null; live: boolean }>;
}

/** Every session of a person, whichever profile it was opened as - a new secret or address ends them all. */
export async function revokeAllOf(
  em: EntityManager,
  person: { staffId: string | null; clientId: string | null },
  reason: NonNullable<RefreshTokenRecord['revokedReason']>,
): Promise<Array<{ staffId: string | null; clientId: string | null; live: boolean }>> {
  return [
    ...(person.staffId ? await revokeRefreshTokens(em, { staffId: person.staffId }, reason) : []),
    ...(person.clientId ? await revokeRefreshTokens(em, { clientId: person.clientId }, reason) : []),
  ];
}

@Injectable()
export class SessionsService {
  private readonly lifetimes: { accessSeconds: number; refreshHours: number; clientRefreshDays: number };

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
      clientRefreshDays: config.get('CLIENT_REFRESH_TOKEN_TTL_DAYS', { infer: true }),
    };
  }

  /**
   * Inside the caller's transaction: resolve permissions, store a refresh
   * token expiring at `expiresAt` (staff, new: now + shift; staff, rotated:
   * inherited; client: always now + window), and sign the access token.
   * Permissions are resolved here and only here and at renewal; a client
   * session has none to resolve.
   */
  async issue(em: EntityManager, subject: SessionSubject, expiresAt?: Date): Promise<TokenPair> {
    const refreshToken = newRefreshToken(subject.tenantId);
    let accessToken: string;
    if ('clientId' in subject) {
      await em.insert(RefreshTokenRecord, {
        tenantId: subject.tenantId,
        clientId: subject.clientId,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.lifetimes.clientRefreshDays * 86_400_000),
      });
      accessToken = await this.tokens.issue(subject);
    } else {
      const perms = await this.permissions.resolve(em, subject.staffId);
      await em.insert(RefreshTokenRecord, {
        tenantId: subject.tenantId,
        staffId: subject.staffId,
        tokenHash: sha256(refreshToken),
        expiresAt: expiresAt ?? new Date(Date.now() + this.lifetimes.refreshHours * 3_600_000),
      });
      accessToken = await this.tokens.issue({ ...subject, perms });
    }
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
          .leftJoin(Credential, 'c', 'c.tenantId = t.tenantId AND (c.staffId = t.staffId OR c.clientId = t.clientId)')
          .select('t.id', 'id')
          .addSelect('t.staffId', 'staffId')
          .addSelect('t.clientId', 'clientId')
          .addSelect('c.userId', 'userId')
          .where('t.tokenHash = :hash AND t.revokedAt IS NULL AND t.expiresAt > now()', { hash: sha256(token) })
          .getRawOne<{ id: string; staffId: string | null; clientId: string | null; userId: string | null }>();
      });
      // No credential left, or none for this profile: the employee was
      // deactivated, or the client's access withdrawn.
      if (!found?.userId) throw cannotRenew();
      const userId = found.userId;

      let profileActive: boolean, tenant;
      try {
        const profile = found.clientId
          ? this.people.clientEmail(tenantId, found.clientId).then((c) => c.found && c.status === 'ACTIVE')
          : this.people.staffActive(tenantId, found.staffId!).then((s) => s.found && s.active);
        [profileActive, tenant] = await Promise.all([profile, this.organization.status(tenantId)]);
      } catch (err) {
        // Fail closed, and leave the token for when they return.
        if (err instanceof DependencyUnavailable) throw Object.assign(cannotRenew(), { dependency: true });
        throw err;
      }
      if (!profileActive || !tenant?.usable) throw cannotRenew();

      const pair = await this.db.run(tenantId, async (em) => {
        // A concurrent renewal holding the lock rotates first; this one then finds nothing.
        const live = await em
          .createQueryBuilder(RefreshTokenRecord, 't')
          .where('t.id = :id AND t.revokedAt IS NULL AND t.expiresAt > now()', { id: found.id })
          .setLock('pessimistic_write')
          .getOne();
        if (!live) throw cannotRenew();
        await em.update(RefreshTokenRecord, { id: live.id }, { revokedAt: () => 'now()', revokedReason: 'ROTATED' });
        return live.clientId
          ? this.issue(em, { tenantId, userId, clientId: live.clientId })
          : this.issue(em, { tenantId, userId, staffId: live.staffId! }, live.expiresAt);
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
   * Sign-out retires the presented token. The answer is the same
   * whether or not it was live; the notice is written only when it was.
   */
  async signOut(token: RefreshToken): Promise<void> {
    const tenantId = splitTenant(token);
    if (!tenantId) return;
    setContextTenant(tenantId);
    await this.db.run(tenantId, async (em) => {
      const [revoked] = await revokeRefreshTokens(em, { tokenHash: sha256(token) }, 'SIGNED_OUT');
      // A client's sign-out is theirs alone to know; Audit records staff sessions.
      if (revoked?.live && revoked.staffId) {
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
