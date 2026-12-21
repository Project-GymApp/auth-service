import { randomUUID } from 'node:crypto';
import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { type EntityManager, MoreThan } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { OriginRateLimit } from '../common/origin-rate-limit';
import type { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import type { OperatorClaims } from '../crypto/interfaces/operator-claims.interface';
import { PasswordService } from '../crypto/password.service';
import { Totp } from '../crypto/totp.service';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { CredentialsService } from '../sign-in/credentials.service';
import { LockoutService } from '../sign-in/lockout.service';
import { invalidCredentials } from '../sign-in/sign-in.service';
import { emailKey } from './email-key';
import { Operator } from './entities/operator.entity';
import { OperatorAction } from './entities/operator-action.entity';
import { OperatorLink } from './entities/operator-link.entity';
import type { Enrolment } from './interfaces/enrolment.interface';
import type { EnteredSession } from './interfaces/entered-session.interface';
import type { OwnAccount } from './interfaces/own-account.interface';
import { OperatorLinksService, linkNotUsable } from './operator-links.service';
import { OperatorSessionsService } from './operator-sessions.service';

/**
 * An operator's own access (015 R-1106): setting password and phone through the
 * invitation, recovering the password, and changing it from inside. Each acts
 * on exactly one person the request does not choose: the link's own operator,
 * or the session's.
 */
const RECOVERIES_PER_ORIGIN_PER_HOUR = 20;
const RECOVERIES_PER_OPERATOR_PER_HOUR = 3;

@Injectable()
export class AccessService implements OnApplicationShutdown {
  private readonly log = new Logger('operator-access');
  private readonly recoveries = new OriginRateLimit(RECOVERIES_PER_ORIGIN_PER_HOUR);
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: TenantTransaction,
    private readonly password: PasswordService,
    private readonly totp: Totp,
    private readonly credentials: CredentialsService,
    private readonly lockout: LockoutService,
    private readonly links: OperatorLinksService,
    private readonly sessions: OperatorSessionsService,
    private readonly deliveries: DeliveryOutboxService,
    private readonly metrics: Metrics,
  ) {}

  /** The key an invitation offers: the same on every reload, until the link is used. */
  async enrolment(secret: Capability): Promise<Enrolment> {
    const { link, operator } = await this.db.system((em) => this.links.live(em, secret, 'INVITATION'));
    const key = this.totp.open(link.totpSecret!, link.id);
    return { name: operator.name, email: operator.email, key: this.totp.asText(key), uri: this.totp.uri(key, operator.email) };
  }

  /** Password and a first code together, so nobody finishes with a phone that does not work. Already inside after it. */
  async set(req: { link: Capability; password: Secret; code: string }): Promise<EnteredSession> {
    const { link, operator } = await this.db.system((em) => this.links.live(em, req.link, 'INVITATION'));
    this.credentials.checkSecretBounds(req.password, 'password');
    const key = this.totp.open(link.totpSecret!, link.id);
    const step = this.totp.stepOf(key, req.code);
    // Not an oracle: whoever holds an unused invitation already sees the key.
    if (step === null) throw new ApiError(422, 'code-not-valid', 'The code is not the one the phone shows', undefined, ['code']);
    const hash = await this.password.hash(req.password);

    const session = await this.db.system(async (em) => {
      await this.links.use(em, link.id);
      const { affected } = await em.update(
        Operator,
        { id: operator.id, state: 'INVITED' },
        { state: 'ACTIVE', passwordHash: hash, totpSecret: this.totp.seal(key, operator.id), totpLastStep: String(step), failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' },
      );
      if (affected !== 1) throw linkNotUsable();
      await em.insert(OperatorAction, { id: randomUUID(), operatorId: operator.id, kind: 'ACCESS_SET', actorOperatorId: operator.id });
      return this.sessions.open(em, operator);
    });
    this.metrics.outcome(undefined, 'operator_link', 'access_set');
    return session;
  }

  /** Never throws. `after` holds the work back until the 202 has been sent, so nothing here can change it. */
  recover(req: { email: EmailAddress; origin: string }, after: Promise<unknown>): void {
    const work = after
      .then(() => this.sendRecovery(req))
      .catch((err: unknown) => {
        this.log.error('operator recovery failed', { failureClass: errorCode(err) });
        return 'error';
      })
      .then((outcome) => this.metrics.outcome(undefined, 'operator_recovery', outcome))
      .finally(() => this.inFlight.delete(work));
    this.inFlight.add(work);
  }

  /** Resolves once every recovery started so far has finished. For tests and shutdown. */
  async drained(): Promise<void> {
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }

  onApplicationShutdown(): Promise<void> {
    return this.drained();
  }

  /** The password only. Every session ends, and entering still asks for the code. */
  async redeem(req: { link: Capability; password: Secret }): Promise<void> {
    const { link, operator } = await this.db.system((em) => this.links.live(em, req.link, 'RECOVERY'));
    this.credentials.checkSecretBounds(req.password, 'password');
    const hash = await this.password.hash(req.password);
    await this.db.system(async (em) => {
      await this.links.use(em, link.id);
      if (!(await this.replacePassword(em, operator, hash))) throw linkNotUsable();
    });
    this.metrics.outcome(undefined, 'operator_link', 'password_recovered');
  }

  async me(claims: OperatorClaims): Promise<OwnAccount> {
    const { session, operator } = await this.current(claims);
    return { id: operator.id, name: operator.name, email: operator.email, session: { startedAt: session.createdAt, endsAt: session.endsAt } };
  }

  /** A wrong current password counts towards the lock, so an open console cannot be used to guess it. */
  async changePassword(claims: OperatorClaims, req: { current: Secret; next: Secret }): Promise<void> {
    const { operator } = await this.current(claims);
    this.credentials.checkSecretBounds(req.next, 'newPassword');
    if (this.lockout.isLocked(operator.lockedUntil)) {
      await this.password.verifyDecoy(req.current);
      throw invalidCredentials();
    }
    if (!(await this.password.verify(req.current, operator.passwordHash!))) {
      if (await this.db.system((em) => this.lockout.recordFailure(em, operator.id, Operator))) this.metrics.lockout();
      throw invalidCredentials();
    }
    const hash = await this.password.hash(req.next);
    await this.db.system(async (em) => {
      if (!(await this.replacePassword(em, operator, hash, claims.sessionId))) throw ApiError.unauthorized();
    });
  }

  private async current(claims: OperatorClaims) {
    const current = await this.db.system((em) => this.sessions.current(em, claims));
    if (!current) throw ApiError.unauthorized();
    return current;
  }

  /** False when the operator stopped being active, or their password changed, since it was read. */
  private async replacePassword(em: EntityManager, operator: Operator, hash: string, keepSession?: string): Promise<boolean> {
    const { affected } = await em.update(
      Operator,
      { id: operator.id, state: 'ACTIVE', passwordHash: operator.passwordHash! },
      { passwordHash: hash, failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' },
    );
    if (affected !== 1) return false;
    await this.links.retireAll(em, operator.id);
    await this.sessions.endAll(em, operator.id, 'PASSWORD_CHANGED', keepSession);
    await em.insert(OperatorAction, { id: randomUUID(), operatorId: operator.id, kind: 'PASSWORD_CHANGED', actorOperatorId: operator.id });
    await this.deliveries.write(em, {
      tenantId: null,
      type: 'OPERATOR_PASSWORD_CHANGED',
      to: new EmailAddress(operator.email),
      variables: { operatorName: operator.name },
    });
    return true;
  }

  private async sendRecovery(req: { email: EmailAddress; origin: string }): Promise<string> {
    if (!this.recoveries.allow(req.origin)) return 'rate_limited_origin';
    return this.db.system(async (em) => {
      // Locked, so two requests at once cannot both slip under the limit.
      const operator = await em.findOne(Operator, { where: { emailKey: emailKey(req.email.reveal()), state: 'ACTIVE' }, lock: { mode: 'pessimistic_write' } });
      if (!operator) return 'no_active_operator';
      const recent = await em.countBy(OperatorLink, { operatorId: operator.id, kind: 'RECOVERY', createdAt: MoreThan(new Date(Date.now() - 3_600_000)) });
      if (recent >= RECOVERIES_PER_OPERATOR_PER_HOUR) return 'rate_limited_operator';
      await this.links.send(em, operator, 'RECOVERY');
      return 'issued';
    });
  }
}
