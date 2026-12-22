import { randomUUID } from 'node:crypto';
import { AccessService } from '../../src/operators/access.service';
import { fieldsOfAnswers, operatorChanges } from '../support/openapi';
import { type TestOperator, activeOperator, bearer, callConsole, codeOf, enter, invited, lastLink } from '../support/operators';
import { RunningService } from '../support/service';

/**
 * Every operator route that changes something leaves one record naming who did it (015 FR-032, SC-006), and
 * no operator answer carries data of a gym's people or money (FR-035, SC-007). The routes and the fields come
 * from the document, so a new one fails here until it is accounted for.
 */
describe('contract: what operators do is recorded, and what they see', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  /** They open, keep or close one's own session, ask for a link or show a key: nothing of an operator changes. */
  const CHANGE_NOTHING = ['post /operator/v1/session', 'post /operator/v1/session/renew', 'post /operator/v1/session/end', 'post /operator/v1/access/enrolment', 'post /operator/v1/recovery'];
  /** Not the console's: the server's shared credential, for a gym's owner. */
  const SERVER_ONLY = ['put /operator/v1/tenants/{tenantId}/owner'];

  type Done = { subject?: string; actor: string; kind: string; res: Response };
  const recorded = async (subject: string, actor: string) =>
    (await svc.owner.query('SELECT kind FROM operator_actions WHERE operator_id = $1 AND actor_operator_id = $2 ORDER BY occurred_at', [subject, actor])).rows.map((r) => r.kind as string);
  const onAnother = async (what: 'restart' | 'deactivate', kind: string): Promise<Done> => {
    const [julian, sofia] = [await activeOperator(svc), await activeOperator(svc)];
    const res = await callConsole(svc, `/operators/${sofia.id}/${what}`, { method: 'POST', headers: bearer(await enter(svc, julian)) });
    return { subject: sofia.id, actor: julian.id, kind, res };
  };
  const own = (o: TestOperator, kind: string, res: Response): Done => ({ subject: o.id, actor: o.id, kind, res });

  const CHANGES: Record<string, () => Promise<Done>> = {
    'post /operator/v1/access': async () => {
      const o = await invited(svc);
      return own(o, 'ACCESS_SET', await callConsole(svc, '/access', { body: { link: o.link, password: o.password, code: codeOf(o.key) } }));
    },
    'post /operator/v1/recovery/redeem': async () => {
      const o = await activeOperator(svc);
      await callConsole(svc, '/recovery', { body: { email: o.email } });
      await svc.l.operator.get(AccessService).drained();
      return own(o, 'PASSWORD_CHANGED', await callConsole(svc, '/recovery/redeem', { body: { link: await lastLink(svc, o.email), password: `another ${randomUUID()}` } }));
    },
    'post /operator/v1/me/password': async () => {
      const o = await activeOperator(svc);
      const body = { currentPassword: o.password, newPassword: `another ${randomUUID()}` };
      return own(o, 'PASSWORD_CHANGED', await callConsole(svc, '/me/password', { body, headers: bearer(await enter(svc, o)) }));
    },
    'post /operator/v1/operators': async () => {
      const o = await activeOperator(svc);
      const res = await callConsole(svc, '/operators', { body: { name: 'Sofía', email: `sofia-${randomUUID()}@example.test` }, headers: bearer(await enter(svc, o)) });
      return { subject: ((await res.clone().json()) as { id: string }).id, actor: o.id, kind: 'INVITED', res };
    },
    'post /operator/v1/operators/{operatorId}/restart': () => onAnother('restart', 'RESTARTED'),
    'post /operator/v1/operators/{operatorId}/deactivate': () => onAnother('deactivate', 'DEACTIVATED'),
  };

  it('every documented route that changes something has a case here', () => {
    expect(operatorChanges()).toEqual([...Object.keys(CHANGES), ...CHANGE_NOTHING, ...SERVER_ONLY].sort());
  });

  it.each(Object.keys(CHANGES))('%s leaves exactly one record', async (route) => {
    const { subject, actor, kind, res } = await CHANGES[route]();
    expect(res.status).toBeLessThan(300);
    const kinds = await recorded(subject!, actor);
    // Someone acting on themselves had set their access before: that is its own record.
    expect(kinds.filter((k) => k === kind)).toHaveLength(1);
    expect(kinds.filter((k) => k !== kind && k !== 'ACCESS_SET')).toEqual([]);
  });

  it('no answer has a field about clients, staff, sales or payments', () => {
    // An operator's own email, and nobody else's.
    expect(fieldsOfAnswers().filter((f) => /client|member|staff|person|sale|payment|charge|invoice|cash|document|birth|phone|email|address|gym|tenant/i.test(f))).toEqual(['email']);
  });
});
