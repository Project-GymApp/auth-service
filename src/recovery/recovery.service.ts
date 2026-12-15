import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { PeopleClient } from '../clients/people.client';
import { OrganizationClient } from '../clients/organization.client';
import { DependencyUnavailable } from '../clients/errors/dependency-unavailable';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { Metrics } from '../observability/metrics';
import { Logger, errorCode } from '../observability/logging';
import { setContextTenant } from '../observability/correlation';
import type { EmailAddress } from '../common/sensitive/email-address';
import { OriginRateLimit } from '../common/origin-rate-limit';
import { issueCapability } from '../secrets/capabilities';
import { SecretCapability } from '../secrets/entities/secret-capability.entity';
import { Credential } from '../sign-in/entities/credential.entity';

/**
 * Recovery.
 *
 * Runs AFTER the 202 has been sent, so the answer is identical in content,
 * status and time whatever happens here - registered or not, rate-limited,
 * or People, Organization or the broker down. Nothing here can
 * change the response, and every outcome ends silently with a metric and a
 * log line naming only the tenant and the outcome class.
 *
 *   per-origin limit -> tenant by short code -> resolve-login -> an active
 *   staff or client profile with a credential -> tenant identity -> one transaction: per-credential limit, then issue a RECOVERY
 *      capability (superseding any earlier one) and write PASSWORD_RECOVERY
 *
 * If the process dies mid-way the request is lost and the person asks again,
 * as they would for any email that did not arrive.
 */
interface RecoveryRequest {
  readonly tenantSlug: string;
  readonly email: EmailAddress;
  readonly origin: string;
}

interface RecoveryPolicy {
  readonly lifetimeMs: number;
  readonly perCredentialPerHour: number;
}

@Injectable()
export class RecoveryService implements OnApplicationShutdown {
  private readonly log = new Logger('recovery');
  private readonly inFlight = new Set<Promise<void>>();
  private readonly perOrigin: OriginRateLimit;
  private readonly policy: RecoveryPolicy;

  constructor(
    private readonly db: TenantTransaction,
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly deliveries: DeliveryOutboxService,
    private readonly metrics: Metrics,
    config: ConfigService<AppConfig, true>,
  ) {
    this.perOrigin = new OriginRateLimit(config.get('RECOVERY_PER_ORIGIN_PER_HOUR', { infer: true }));
    this.policy = {
      lifetimeMs: config.get('RECOVERY_TTL_MINUTES', { infer: true }) * 60_000,
      perCredentialPerHour: config.get('RECOVERY_PER_CREDENTIAL_PER_HOUR', { infer: true }),
    };
  }

  /** After the listener has closed, so no new recovery can start behind the drain. */
  onApplicationShutdown(): Promise<void> {
    return this.drained();
  }

  /** Never throws. `after` holds the work back until it settles - the 202 being sent. */
  run(req: RecoveryRequest, after: Promise<unknown> = Promise.resolve()): Promise<void> {
    const p = after.then(() => this.attempt(req)).finally(() => this.inFlight.delete(p));
    this.inFlight.add(p);
    return p;
  }

  /** Resolves once every recovery started so far has finished. For tests and shutdown. */
  async drained(): Promise<void> {
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }

  private async attempt(req: RecoveryRequest): Promise<void> {
    let tenantId: string | undefined;
    let outcome: string;
    try {
      outcome = await this.issue(req, (t) => (tenantId = t));
    } catch (err) {
      outcome = err instanceof DependencyUnavailable ? 'dependency_unavailable' : 'error';
      if (outcome === 'error') this.log.error('recovery failed', { failureClass: errorCode(err) });
    }
    if (outcome === 'rate_limited_origin') this.metrics.limited(tenantId, 'per_origin');
    if (outcome === 'rate_limited_credential') this.metrics.limited(tenantId, 'per_credential');
    this.metrics.outcome(tenantId, 'recovery', outcome);
    this.log.info('recovery', { outcome });
  }

  private async issue(req: RecoveryRequest, tenantResolved: (t: string) => void): Promise<string> {
    if (!this.perOrigin.allow(req.origin)) return 'rate_limited_origin';

    const tenant = await this.organization.bySlug(req.tenantSlug);
    if (!tenant) return 'unknown_gym';
    const t = tenant.tenantId;
    tenantResolved(t);
    setContextTenant(t);

    const person = await this.people.resolveLogin(t, req.email);
    if (!person.found) return 'unknown_person';
    // A credential serving an active staff profile, or an active client profile
    // with portal access (013): one credential per person, either profile.
    const staff = person.staffId && person.staffStatus === 'ACTIVE' ? { staffId: person.staffId } : null;
    const client = person.clientId && person.clientStatus === 'ACTIVE' ? { clientId: person.clientId } : null;
    if (!staff && !client) return 'no_active_profile';

    const credential = await this.db.run(t, async (em) => {
      return em.findOne(Credential, {
        select: { id: true },
        where: [staff, client].filter((p) => p !== null).map((p) => ({ userId: person.userId, ...p })),
      });
    });
    if (!credential) return 'no_credential';

    const gym = await this.organization.identity(t);
    if (!gym) throw new DependencyUnavailable('organization');

    return this.db.run(t, async (em) => {
      // The credential row is locked so two concurrent requests cannot both
      // slip under the per-credential rate.
      await em.findOne(Credential, { select: { id: true }, where: { id: credential.id }, lock: { mode: 'pessimistic_write' } });
      const recent = await em
        .createQueryBuilder(SecretCapability, 's')
        .where("s.credentialId = :id AND s.occasion = 'RECOVERY' AND s.issuedAt > now() - interval '1 hour'", { id: credential.id })
        .getCount();
      if (recent >= this.policy.perCredentialPerHour) return 'rate_limited_credential';

      const { capability, expiresAt } = await issueCapability(em, t, credential.id, 'RECOVERY', this.policy.lifetimeMs);
      await this.deliveries.write(em, {
        tenantId: t,
        type: 'PASSWORD_RECOVERY',
        to: req.email,
        variables: { gymName: gym.name, gymSlug: gym.slug },
        capability,
        capabilityExpiresAt: expiresAt,
      });
      return 'issued';
    });
  }
}
