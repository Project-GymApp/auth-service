import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { PasswordService } from '../crypto/password.service';
import { Metrics } from '../observability/metrics';
import { Logger } from '../observability/logging';
import { setContextTenant } from '../observability/correlation';
import { ApiError } from '../common/errors/api-error';
import type { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import { SessionsService } from '../sessions/sessions.service';
import type { TokenPair } from '../sessions/interfaces/token-pair.interface';
import { Credential } from './entities/credential.entity';
import { LockoutService } from './lockout.service';

/**
 * Sign-in.
 *
 *   short code -> tenant, status, provisioning (Organization)
 *   email -> user, staff, staff status (People)
 *   own credential: set? locked?
 *   Argon2 verify - EXACTLY ONE per request, against the stored hash or the
 *     decoy, so no refusal is faster than a wrong password
 *   tenant ACTIVE and COMPLETE
 *   permissions, tokens; failure count reset, last_login_at set
 *
 * Every refusal - unknown gym, unknown person, no staff profile, inactive,
 * never set, locked, wrong secret, gym not usable, People or Organization
 * down - is the same 401 with the same body. Argon2 alone
 * (~20 ms) no longer hides the lookups and the failure count a wrong secret
 * costs, so every refusal is also held until REFUSAL_FLOOR_MS after the
 * request began. The reason
 * reaches only an aggregate metric and a log line carrying the tenant, the
 * correlation id and the outcome class - never the password, the stored hash,
 * the address or anything else about the person.
 */
interface SignInRequest {
  readonly tenantSlug: string;
  readonly email: EmailAddress;
  readonly password: Secret;
}

/**
 * ponytail: fixed floor; a refusal path slower than this (a dependency near its
 * timeout, a loaded machine) is timed as it is. Raise it if tests/enumeration drifts.
 */
const REFUSAL_FLOOR_MS = 200;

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

  constructor(
    private readonly db: TenantTransaction,
    private readonly password: PasswordService,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly sessions: SessionsService,
    private readonly lockout: LockoutService,
    private readonly metrics: Metrics,
  ) {}

  async signIn(req: SignInRequest): Promise<TokenPair> {
    const started = performance.now();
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
    const verified = verifiable ? await this.password.verify(req.password, verifiable) : await this.password.verifyDecoy(req.password);

    if (!target || !verifiable) return this.refuse(started, tenantId, reason);
    if (!verified) {
      const t = target;
      const lockedNow = await this.db.run(t.tenantId, (em) => this.lockout.recordFailure(em, t.credentialId));
      if (lockedNow) this.metrics.lockout(t.tenantId);
      return this.refuse(started, tenantId, 'wrong_secret');
    }
    if (!target.usable) return this.refuse(started, tenantId, 'gym_not_usable');

    const t = target;
    const pair = await this.db.run(t.tenantId, async (em) => {
      await this.lockout.recordSuccess(em, t.credentialId);
      return this.sessions.issue(em, { tenantId: t.tenantId, userId: t.userId, staffId: t.staffId });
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

    const credential = await this.db.run(tenant.tenantId, async (em) => {
      return em.findOne(Credential, { where: { userId: person.userId, staffId } });
    });
    if (!credential) return [undefined, tenant.tenantId, 'no_credential'];

    const target: Target = {
      tenantId: tenant.tenantId,
      usable: tenant.usable,
      userId: person.userId,
      staffId,
      credentialId: credential.id,
      hash: credential.passwordHash,
      locked: this.lockout.isLocked(credential.lockedUntil),
    };
    const reason = !target.hash ? 'not_set' : target.locked ? 'locked' : 'pending';
    return [target, tenant.tenantId, reason];
  }

  private async refuse(started: number, tenantId: string | undefined, reason: string): Promise<never> {
    this.metrics.outcome(tenantId, 'sign_in', reason);
    // The tenant comes from the request context, set once the short code resolved.
    this.log.info('sign-in refused', { outcome: reason });
    const wait = REFUSAL_FLOOR_MS - (performance.now() - started);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    throw invalidCredentials();
  }
}
