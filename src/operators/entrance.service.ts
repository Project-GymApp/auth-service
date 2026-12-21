import { Injectable } from '@nestjs/common';
import { OriginRateLimit } from '../common/origin-rate-limit';
import type { EmailAddress } from '../common/sensitive/email-address';
import type { Secret } from '../common/sensitive/secret';
import type { SessionToken } from '../common/sensitive/session-token';
import { ApiError } from '../common/errors/api-error';
import { PasswordService } from '../crypto/password.service';
import { Totp } from '../crypto/totp.service';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { LockoutService } from '../sign-in/lockout.service';
import { REFUSAL_FLOOR_MS, invalidCredentials } from '../sign-in/sign-in.service';
import { emailKey } from './email-key';
import { Operator } from './entities/operator.entity';
import type { EnteredSession } from './interfaces/entered-session.interface';
import type { RenewedSession } from './interfaces/renewed-session.interface';
import { OperatorSessionsService } from './operator-sessions.service';

/**
 * Entering the console (015 R-1104): email, password and the phone's code in
 * one request, and password and code both checked every time.
 *
 * Every refusal - unknown email, wrong password, wrong or used code, invited,
 * deactivated, locked, too many attempts from one source - is the same 401 with
 * the same body, after one Argon2 verification and never before the floor staff
 * sign-in has. The reason reaches only an aggregate metric and a log line with
 * no email.
 */
interface EntranceRequest {
  readonly email: EmailAddress;
  readonly password: Secret;
  readonly code: string;
  readonly origin: string;
}

const ATTEMPTS_PER_ORIGIN_PER_HOUR = 30;

@Injectable()
export class EntranceService {
  private readonly log = new Logger('operator-entrance');
  private readonly perOrigin = new OriginRateLimit(ATTEMPTS_PER_ORIGIN_PER_HOUR);

  constructor(
    private readonly db: TenantTransaction,
    private readonly password: PasswordService,
    private readonly totp: Totp,
    private readonly lockout: LockoutService,
    private readonly sessions: OperatorSessionsService,
    private readonly metrics: Metrics,
  ) {}

  async enter(req: EntranceRequest): Promise<EnteredSession> {
    const started = performance.now();
    const allowed = this.perOrigin.allow(req.origin);
    const operator = await this.db.system((em) => em.findOneBy(Operator, { emailKey: emailKey(req.email.reveal()) }));

    let reason = 'locked';
    if (!operator) reason = 'unknown_operator';
    else if (operator.state !== 'ACTIVE') reason = 'not_active';
    if (!allowed) reason = 'rate_limited_origin';

    // The one hash. Every path reaches this line exactly once.
    const usable = operator?.state === 'ACTIVE' && allowed && !this.lockout.isLocked(operator.lockedUntil) ? operator : null;
    const verified = usable ? await this.password.verify(req.password, usable.passwordHash!) : await this.password.verifyDecoy(req.password);
    if (!usable) return this.refuse(started, reason);

    const step = this.totp.stepOf(this.totp.open(usable.totpSecret!, usable.id), req.code);
    const session = verified && step !== null ? await this.accept(usable, step) : null;
    if (!session) {
      if (await this.db.system((em) => this.lockout.recordFailure(em, usable.id, Operator))) this.metrics.lockout();
      return this.refuse(started, verified ? 'wrong_code' : 'wrong_password');
    }
    this.metrics.outcome(undefined, 'operator_entrance', 'success');
    this.log.info('operator entered', { outcome: 'success' });
    return session;
  }

  /** One answer for every reason a session is over. */
  async renew(token: SessionToken): Promise<RenewedSession> {
    const renewed = await this.db.system((em) => this.sessions.renew(em, token));
    if (!renewed) throw ApiError.unauthorized('session-ended', 'The session has ended');
    return renewed;
  }

  async end(token: SessionToken): Promise<void> {
    await this.db.system((em) => this.sessions.signOut(em, token));
  }

  /**
   * Null when the code was already used, or the account changed since it was
   * read: of two requests with one code, the conditional update lets one in.
   */
  private accept(operator: Operator, step: number): Promise<EnteredSession | null> {
    return this.db.system(async (em) => {
      const { affected } = await em
        .createQueryBuilder()
        .update(Operator)
        .set({ totpLastStep: String(step), failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' })
        .where('id = :id AND password_hash = :hash AND (totp_last_step IS NULL OR totp_last_step < :step)', { id: operator.id, hash: operator.passwordHash, step })
        .execute();
      return affected === 1 ? this.sessions.open(em, operator) : null;
    });
  }

  private async refuse(started: number, reason: string): Promise<never> {
    this.metrics.outcome(undefined, 'operator_entrance', reason);
    this.log.info('operator refused', { outcome: reason });
    const wait = REFUSAL_FLOOR_MS - (performance.now() - started);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    throw invalidCredentials();
  }
}
