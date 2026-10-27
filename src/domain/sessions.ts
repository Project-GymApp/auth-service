import { withTenant, type Tx } from '../persistence/db';
import type { SessionTokens } from '../crypto/session-token';
import { newRefreshToken, sha256, splitTenant } from '../crypto/tokens';
import type { PeopleClient } from '../clients/people.client';
import type { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { writeNotice } from '../messaging/outbox';
import type { Metrics } from '../observability/metrics';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../api/error.filter';
import type { RefreshToken } from '../sensitive';
import type { Catalog } from './catalog';
import { effectivePermissions } from './effective-permissions';

/**
 * Sessions: issuance, renewal and sign-out (FR-030-FR-038, research R-007).
 *
 * A refresh token is stored as its SHA-256 and carries its tenant as a
 * prefix, so renewal can scope its lookup under row-level security before
 * any session exists (R-003). Its 12 hours run from sign-in: a successor
 * inherits its predecessor's expiry, so renewal cannot outlast the shift.
 */
export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: RefreshToken;
  readonly expiresIn: number;
}

export interface SessionSubject {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
}

export function cannotRenew(): ApiError {
  return new ApiError(401, 'invalid-refresh-token', 'Session cannot be renewed');
}

export class Sessions {
  constructor(
    private readonly tokens: SessionTokens,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly catalog: Catalog,
    private readonly metrics: Metrics,
    private readonly lifetimes: { accessSeconds: number; refreshHours: number },
  ) {}

  /**
   * Inside the caller's transaction: resolve permissions, store a refresh
   * token expiring at `expiresAt` (new: now + shift; rotated: inherited), and
   * sign the access token. Permissions are resolved here and only here and at
   * renewal (FR-052).
   */
  async issue(tx: Tx, subject: SessionSubject, expiresAt?: Date): Promise<TokenPair> {
    const perms = await effectivePermissions(tx, subject.staffId, this.catalog);
    const refreshToken = newRefreshToken(subject.tenantId);
    await tx.query(
      'INSERT INTO refresh_tokens (tenant_id, staff_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
      [
        subject.tenantId,
        subject.staffId,
        sha256(refreshToken),
        expiresAt ?? new Date(Date.now() + this.lifetimes.refreshHours * 3_600_000),
      ],
    );
    const accessToken = await this.tokens.issue({ ...subject, perms });
    return { accessToken, refreshToken, expiresIn: this.lifetimes.accessSeconds };
  }

  /**
   * Renewal: find, check People and Organization BEFORE rotating - an outage
   * must not consume the person's token - then rotate with one conditional
   * UPDATE, so concurrent renewals of one token yield exactly one winner.
   */
  async renew(token: RefreshToken): Promise<TokenPair> {
    const tenantId = splitTenant(token);
    try {
      if (!tenantId) throw cannotRenew();
      setContextTenant(tenantId);

      const found = await withTenant(tenantId, async (tx) => {
        const { rows } = await tx.query<{ id: string; staff_id: string; user_id: string | null }>(
          `SELECT t.id, t.staff_id, c.user_id
             FROM refresh_tokens t
             LEFT JOIN credentials c ON c.tenant_id = t.tenant_id AND c.staff_id = t.staff_id
            WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()`,
          [sha256(token)],
        );
        return rows[0];
      });
      // No credential left means the employee was deactivated.
      if (!found?.user_id) throw cannotRenew();

      let staff, tenant;
      try {
        [staff, tenant] = await Promise.all([
          this.people.staffActive(tenantId, found.staff_id),
          this.organization.status(tenantId),
        ]);
      } catch (err) {
        // Fail closed (FR-028), and leave the token for when they return.
        if (err instanceof DependencyUnavailable) throw Object.assign(cannotRenew(), { dependency: true });
        throw err;
      }
      if (!staff.found || !staff.active || !tenant?.usable) throw cannotRenew();

      const pair = await withTenant(tenantId, async (tx) => {
        const rotated = await tx.query<{ expires_at: Date }>(
          `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'ROTATED'
            WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()
           RETURNING expires_at`,
          [found.id],
        );
        if (rotated.rowCount !== 1) throw cannotRenew();
        return this.issue(tx, { tenantId, userId: found.user_id!, staffId: found.staff_id }, rotated.rows[0].expires_at);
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
    await withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ staff_id: string; live: boolean }>(
        `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'SIGNED_OUT'
          WHERE token_hash = $1 AND revoked_at IS NULL
         RETURNING staff_id, expires_at > now() AS live`,
        [sha256(token)],
      );
      if (rows[0]?.live) {
        await writeNotice(tx, {
          tenantId,
          eventType: 'auth.session.revoked',
          actorStaffId: rows[0].staff_id,
          payload: { staffId: rows[0].staff_id, reason: 'SIGNED_OUT' },
        });
      }
    });
  }
}
