import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import type { OperatorClaims } from '../crypto/interfaces/operator-claims.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { emailKey } from './email-key';
import { Operator } from './entities/operator.entity';
import { OperatorAction } from './entities/operator-action.entity';
import { OperatorSession } from './entities/operator-session.entity';
import type { OperatorAuthor } from './interfaces/operator-author.interface';
import type { OperatorDetail } from './interfaces/operator-detail.interface';
import type { OperatorView } from './interfaces/operator-view.interface';
import { OperatorLinksService } from './operator-links.service';
import { OperatorSessionsService } from './operator-sessions.service';

/** Every change of who is an operator takes this lock, so two at once are ordered. */
const LOCK = 15_001;

export function operatorExists(): ApiError {
  return new ApiError(409, 'operator-exists', 'There is already an operator with this email', undefined, ['email']);
}

const author = (operatorId: string | null): OperatorAuthor => (operatorId ? { type: 'OPERATOR', id: operatorId } : { type: 'SERVER' });

/**
 * Who is an operator (015 R-1107, R-1108). Whoever creates or restarts one
 * never learns the link: it goes to that person's email, and only they set
 * their password and phone. `actor` is null when it is done from the server.
 *
 * Whoever acts is checked again under the lock and is never the one affected,
 * so at least one active operator always remains without counting them.
 */
@Injectable()
export class OperatorsService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly links: OperatorLinksService,
    private readonly sessions: OperatorSessionsService,
  ) {}

  /** Everyone, deactivated included, by name. */
  list(actor: OperatorClaims): Promise<OperatorView[]> {
    return this.db.system(async (em) => {
      await this.stillActive(em, actor);
      return this.views(em, await em.find(Operator, { order: { name: 'ASC', id: 'ASC' } }));
    });
  }

  detail(actor: OperatorClaims, operatorId: string): Promise<OperatorDetail> {
    return this.db.system(async (em) => {
      await this.stillActive(em, actor);
      const operator = await this.find(em, { id: operatorId });
      const actions = await em.find(OperatorAction, { where: { operatorId }, order: { occurredAt: 'DESC' } });
      return {
        ...(await this.view(em, operator)),
        actions: actions.map(({ kind, actorOperatorId, occurredAt }) => ({ kind, actor: author(actorOperatorId), occurredAt })),
      };
    });
  }

  invite(person: { name: string; email: string }, actor: OperatorClaims | null): Promise<OperatorView> {
    return this.exclusively(actor, async (em) => {
      const key = emailKey(person.email);
      if (await em.existsBy(Operator, { emailKey: key })) throw operatorExists();
      const id = randomUUID();
      await em.insert(Operator, { id, name: person.name.trim(), email: person.email.trim(), emailKey: key, state: 'INVITED', invitedBy: actor?.operatorId ?? null });
      const operator = await em.findOneByOrFail(Operator, { id });
      await this.record(em, id, 'INVITED', actor);
      await this.links.send(em, operator, 'INVITATION');
      return this.view(em, operator);
    });
  }

  /** Forgets password and phone, ends every session and sends a new invitation. Also brings back a deactivated operator. */
  restart(which: { id: string } | { emailKey: string }, actor: OperatorClaims | null): Promise<OperatorView> {
    return this.exclusively(actor, async (em) => {
      const operator = await this.shutOut(em, await this.find(em, which), 'INVITED', actor);
      await this.links.send(em, operator, 'INVITATION');
      return this.view(em, operator);
    });
  }

  /** Out at once: what they did keeps their name, and only a restart brings them back. */
  deactivate(operatorId: string, actor: OperatorClaims): Promise<OperatorView> {
    return this.exclusively(actor, async (em) => {
      const operator = await this.find(em, { id: operatorId });
      if (operator.state === 'DEACTIVATED') throw new ApiError(409, 'already-deactivated', 'This operator is already deactivated');
      return this.view(em, await this.shutOut(em, operator, 'DEACTIVATED', actor));
    });
  }

  private async shutOut(em: EntityManager, { id }: Operator, state: 'INVITED' | 'DEACTIVATED', actor: OperatorClaims | null): Promise<Operator> {
    if (id === actor?.operatorId) throw new ApiError(409, 'not-yourself', 'Nobody restarts or deactivates their own access');
    const kind = state === 'INVITED' ? 'RESTARTED' : 'DEACTIVATED';
    await em.update(
      Operator,
      { id },
      { state, passwordHash: null, totpSecret: null, totpLastStep: null, failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' },
    );
    await this.sessions.endAll(em, id, kind);
    await this.links.retireAll(em, id);
    await this.record(em, id, kind, actor);
    return em.findOneByOrFail(Operator, { id });
  }

  private async find(em: EntityManager, which: { id: string } | { emailKey: string }): Promise<Operator> {
    const operator = 'id' in which && !isUUID(which.id, 'loose') ? null : await em.findOneBy(Operator, which);
    if (!operator) throw ApiError.notFound();
    return operator;
  }

  private async view(em: EntityManager, operator: Operator): Promise<OperatorView> {
    return (await this.views(em, [operator]))[0];
  }

  private async views(em: EntityManager, operators: Operator[]): Promise<OperatorView[]> {
    const entries = await em
      .createQueryBuilder(OperatorSession, 's')
      .select('s.operatorId', 'operatorId')
      .addSelect('max(s.createdAt)', 'at')
      .where('s.operatorId = ANY (:ids)', { ids: operators.map(({ id }) => id) })
      .groupBy('s.operatorId')
      .getRawMany<{ operatorId: string; at: Date }>();
    const lastEntered = new Map(entries.map(({ operatorId, at }) => [operatorId, at]));
    return operators.map(({ id, name, email, state, invitedBy, createdAt }) => ({
      id, name, email, state, invitedBy: author(invitedBy), createdAt, lastEnteredAt: lastEntered.get(id) ?? null,
    }));
  }

  private async stillActive(em: EntityManager, actor: OperatorClaims): Promise<void> {
    if (!(await this.sessions.current(em, actor))) throw ApiError.unauthorized();
  }

  private record(em: EntityManager, operatorId: string, kind: OperatorAction['kind'], actor: OperatorClaims | null) {
    return em.insert(OperatorAction, { id: randomUUID(), operatorId, kind, actorOperatorId: actor?.operatorId ?? null });
  }

  private exclusively<T>(actor: OperatorClaims | null, work: (em: EntityManager) => Promise<T>): Promise<T> {
    return this.db.system(async (em) => {
      await em.createQueryBuilder().select(`pg_advisory_xact_lock(${LOCK})`).fromDummy().getRawOne();
      if (actor) await this.stillActive(em, actor);
      return work(em);
    });
  }
}
