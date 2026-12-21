import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { emailKey } from './email-key';
import { Operator } from './entities/operator.entity';
import { OperatorAction } from './entities/operator-action.entity';
import { OperatorLinksService } from './operator-links.service';
import { OperatorSessionsService } from './operator-sessions.service';

/**
 * Who is an operator (015 R-1107, R-1108). Whoever creates or restarts one
 * never learns the link: it goes to that person's email, and only they set
 * their password and phone. `actor` is null when it is done from the server.
 */
/** Every change of who is an operator takes this lock, so two at once are ordered. */
const LOCK = 15_001;

export function operatorExists(): ApiError {
  return new ApiError(409, 'operator-exists', 'There is already an operator with this email', undefined, ['email']);
}

@Injectable()
export class OperatorsService {
  constructor(
    private readonly db: TenantTransaction,
    private readonly links: OperatorLinksService,
    private readonly sessions: OperatorSessionsService,
  ) {}

  invite(person: { name: string; email: string }, actor: string | null): Promise<string> {
    return this.exclusively(async (em) => {
      const key = emailKey(person.email);
      if (await em.existsBy(Operator, { emailKey: key })) throw operatorExists();
      const operator = em.create(Operator, { id: randomUUID(), name: person.name.trim(), email: person.email.trim(), emailKey: key, state: 'INVITED', invitedBy: actor });
      await em.insert(Operator, operator);
      await this.record(em, operator.id, 'INVITED', actor);
      await this.links.send(em, operator, 'INVITATION');
      return operator.id;
    });
  }

  /** Forgets password and phone, ends every session and sends a new invitation. Also brings back a deactivated operator. */
  restart(which: { id: string } | { emailKey: string }, actor: string | null): Promise<string> {
    return this.exclusively(async (em) => {
      const operator = await em.findOneBy(Operator, which);
      if (!operator) throw ApiError.notFound();
      await em.update(
        Operator,
        { id: operator.id },
        { state: 'INVITED', passwordHash: null, totpSecret: null, totpLastStep: null, failedAttempts: 0, lockedUntil: null, updatedAt: () => 'now()' },
      );
      await this.sessions.endAll(em, operator.id, 'RESTARTED');
      await this.links.retireAll(em, operator.id);
      await this.record(em, operator.id, 'RESTARTED', actor);
      await this.links.send(em, operator, 'INVITATION');
      return operator.id;
    });
  }

  private record(em: EntityManager, operatorId: string, kind: OperatorAction['kind'], actorOperatorId: string | null) {
    return em.insert(OperatorAction, { id: randomUUID(), operatorId, kind, actorOperatorId });
  }

  private exclusively<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return this.db.system(async (em) => {
      await em.createQueryBuilder().select(`pg_advisory_xact_lock(${LOCK})`).fromDummy().getRawOne();
      return work(em);
    });
  }
}
