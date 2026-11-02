import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { withTenant } from '../database/db';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/http';
import { hashSecret, needsRehash, verifyDummy, verifySecret } from '../crypto/password';
import { Metrics } from '../observability/metrics';
import { Logger } from '../observability/logging';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/error.filter';
import type { EmailAddress, Secret } from '../common/sensitive';
import { type LockoutPolicy, isLocked, lockoutPolicy, recordFailure, recordSuccess } from './lockout';
import { SessionsService, type TokenPair } from './sessions.service';

/**
 * Sign-in (FR-022-FR-030, research R-006).
 *
 *   C7a short code -> tenant, status, provisioning
 *   C1  email -> user, staff, staff status
 *   own credential: set? locked?
 *   scrypt verify - EXACTLY ONE per request, against the stored hash or the
 *     dummy, so no refusal is faster than a wrong password
 *   tenant ACTIVE and COMPLETE
 *   permissions, tokens; failure count reset, last_login_at set
 *
 * Every refusal - unknown gym, unknown person, no staff profile, inactive,
 * never set, locked, wrong secret, gym not usable, People or Organization
 * down - is the same 401 with the same body (FR-027, FR-028). The reason
 * reaches only an aggregate metric and a log line carrying the tenant, the
 * correlation id and the outcome class - never the password, the stored hash,
 * the address or anything else about the person (US8 AS-8).
 */
export interface SignInRequest {
  readonly tenantSlug: string;
  readonly email: EmailAddress;
  readonly password: Secret;
}

export function invalidCredentials(): ApiError {
  return new ApiError(401, 'invalid-credentials', 'Invalid credentials');
}

interface Target {
  tenantId: string;
  usable: boolean;
  userId: string;
  staffId: string;
  credentialId: string;
  hash: string | null;
  locked: boolean;
}

@Injectable()
export class SignInService {
  private readonly log = new Logger('sign-in');
  private readonly lockout: LockoutPolicy;

  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly sessions: SessionsService,
    private readonly metrics: Metrics,
    config: ConfigService<AppConfig, true>,
  ) {
    this.lockout = lockoutPolicy(config);
  }

  async signIn(req: SignInRequest): Promise<TokenPair> {
    let tenantId: string | undefined;
    let target: Target | undefined;
    let reason = 'unknown';
    try {
      [target, tenantId, reason] = await this.resolve(req);
    } catch (err) {
      if (!(err instanceof DependencyUnavailable)) throw err;
      reason = 'dependency_unavailable';
    }

    // The one hash. Every path reaches this line exactly once.
    const verifiable = target?.hash && !target.locked ? target.hash : null;
    const verified = verifiable ? await verifySecret(req.password, verifiable) : await verifyDummy(req.password);

    if (!target || !verifiable) return this.refuse(tenantId, reason);
    if (!verified) {
      const t = target;
      const lockedNow = await withTenant(t.tenantId, (tx) => recordFailure(tx, t.credentialId, this.lockout));
      if (lockedNow) this.metrics.lockout(t.tenantId);
      return this.refuse(tenantId, 'wrong_secret');
    }
    if (!target.usable) return this.refuse(tenantId, 'gym_not_usable');

    const t = target;
    const rehash = needsRehash(verifiable) ? await hashSecret(req.password) : null;
    const pair = await withTenant(t.tenantId, async (tx) => {
      await recordSuccess(tx, t.credentialId);
      if (rehash) await tx.query('UPDATE credentials SET password_hash = $2 WHERE id = $1', [t.credentialId, rehash]);
      return this.sessions.issue(tx, { tenantId: t.tenantId, userId: t.userId, staffId: t.staffId });
    });
    this.metrics.outcome(t.tenantId, 'sign_in', 'success');
    this.log.info('sign-in', { outcome: 'success' });
    return pair;
  }

  /** Who and what the request names, or why it names nothing usable. Makes no hash. */
  private async resolve(req: SignInRequest): Promise<[Target | undefined, string | undefined, string]> {
    const tenant = await this.organization.bySlug(req.tenantSlug);
    if (!tenant) return [undefined, undefined, 'unknown_gym'];
    setContextTenant(tenant.tenantId);

    const person = await this.people.resolveLogin(tenant.tenantId, req.email);
    if (!person.found) return [undefined, tenant.tenantId, 'unknown_person'];
    if (!person.staffId) return [undefined, tenant.tenantId, 'no_staff_profile'];
    if (person.staffStatus !== 'ACTIVE') return [undefined, tenant.tenantId, 'staff_inactive'];
    const staffId = person.staffId;

    const credential = await withTenant(tenant.tenantId, async (tx) => {
      const { rows } = await tx.query<{ id: string; password_hash: string | null; locked_until: Date | null }>(
        'SELECT id, password_hash, locked_until FROM credentials WHERE user_id = $1 AND staff_id = $2',
        [person.userId, staffId],
      );
      return rows[0];
    });
    if (!credential) return [undefined, tenant.tenantId, 'no_credential'];

    const target: Target = {
      tenantId: tenant.tenantId,
      usable: tenant.usable,
      userId: person.userId,
      staffId,
      credentialId: credential.id,
      hash: credential.password_hash,
      locked: isLocked(credential.locked_until),
    };
    const reason = !target.hash ? 'not_set' : target.locked ? 'locked' : 'pending';
    return [target, tenant.tenantId, reason];
  }

  private refuse(tenantId: string | undefined, reason: string): never {
    this.metrics.outcome(tenantId, 'sign_in', reason);
    // The tenant comes from the request context, set once the short code resolved.
    this.log.info('sign-in refused', { outcome: reason });
    throw invalidCredentials();
  }
}
