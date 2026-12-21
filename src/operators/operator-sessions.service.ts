import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, IsNull, Not } from 'typeorm';
import type { SessionToken } from '../common/sensitive/session-token';
import type { OperatorClaims } from '../crypto/interfaces/operator-claims.interface';
import { OperatorTokens } from '../crypto/operator-token.service';
import { newSessionToken, sha256Hex } from '../crypto/tokens';
import { Operator } from './entities/operator.entity';
import { OperatorSession } from './entities/operator-session.entity';
import type { EnteredSession } from './interfaces/entered-session.interface';
import type { RenewedSession } from './interfaces/renewed-session.interface';

/**
 * The console's sessions (015 R-1103). One lives until sign-out, 30 minutes
 * without use or 12 hours, and only while its operator is active. Its token
 * does not rotate: a repeated renewal is harmless, and the server can end it.
 */
const LIFETIME_MS = 12 * 3_600_000;
const LIVE = "ended_at IS NULL AND now() < ends_at AND now() < last_used_at + interval '30 minutes'";
const OF_ACTIVE = "EXISTS (SELECT 1 FROM operators o WHERE o.id = operator_id AND o.state = 'ACTIVE')";

@Injectable()
export class OperatorSessionsService {
  constructor(private readonly tokens: OperatorTokens) {}

  async open(em: EntityManager, operator: Operator): Promise<EnteredSession> {
    const id = randomUUID();
    const sessionToken = newSessionToken();
    const endsAt = new Date(Date.now() + LIFETIME_MS);
    await em.insert(OperatorSession, { id, operatorId: operator.id, tokenHash: sha256Hex(sessionToken), endsAt });
    return { sessionToken, ...(await this.access(operator, id, endsAt)) };
  }

  /** Null whatever the reason it is over. The check and the use are one statement. */
  async renew(em: EntityManager, token: SessionToken): Promise<RenewedSession | null> {
    const { raw } = await em
      .createQueryBuilder()
      .update(OperatorSession)
      .set({ lastUsedAt: () => 'now()' })
      .where(`token_hash = :hash AND ${LIVE} AND ${OF_ACTIVE}`, { hash: sha256Hex(token) })
      .returning('id, operator_id AS "operatorId", ends_at AS "endsAt"')
      .execute();
    const session = (raw as { id: string; operatorId: string; endsAt: Date }[])[0];
    if (!session) return null;
    return this.access(await em.findOneByOrFail(Operator, { id: session.operatorId }), session.id, session.endsAt);
  }

  async signOut(em: EntityManager, token: SessionToken): Promise<void> {
    await em.update(OperatorSession, { tokenHash: sha256Hex(token), endedAt: IsNull() }, { endedAt: () => 'now()', endReason: 'SIGNED_OUT' });
  }

  async endAll(em: EntityManager, operatorId: string, endReason: 'PASSWORD_CHANGED' | 'RESTARTED' | 'DEACTIVATED', keep?: string): Promise<void> {
    await em.update(OperatorSession, { operatorId, endedAt: IsNull(), ...(keep ? { id: Not(keep) } : {}) }, { endedAt: () => 'now()', endReason });
  }

  /** The session and operator an access token names, if both still stand. */
  async current(em: EntityManager, { operatorId, sessionId }: OperatorClaims): Promise<{ session: OperatorSession; operator: Operator } | null> {
    const session = await em.createQueryBuilder(OperatorSession, 's').where({ id: sessionId, operatorId, endedAt: IsNull() }).andWhere('now() < s.endsAt').getOne();
    const operator = session && (await em.findOneBy(Operator, { id: operatorId, state: 'ACTIVE' }));
    return operator ? { session, operator } : null;
  }

  private async access(operator: Operator, sessionId: string, endsAt: Date): Promise<RenewedSession> {
    const { token, expiresIn } = await this.tokens.issue({ operatorId: operator.id, sessionId }, endsAt);
    return { accessToken: token, expiresIn, operator: { id: operator.id, name: operator.name, email: operator.email }, endsAt };
  }
}
