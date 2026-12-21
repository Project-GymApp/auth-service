import { randomUUID } from 'node:crypto';
import { run } from '../../src/operators/operators.cli';
import { activeOperator, callConsole, enter, lastLink, operatorMail, renew } from '../support/operators';
import { RunningService } from '../support/service';

/** The first operator, and a lone operator's way back, from the server only (015 FR-021, R-1108). */
describe('integration: the operators\' commands', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  it('creates an invited operator and asks for the email, never printing the link', async () => {
    const email = `First-${randomUUID()}@example.test`;
    const printed = await run(['create', '--name', '  Julián Rojas ', '--email', email], svc.configuration);
    const { rows } = await svc.owner.query('SELECT id, name, state, invited_by FROM operators WHERE email = $1', [email]);
    expect(rows).toEqual([{ id: expect.any(String), name: 'Julián Rojas', state: 'INVITED', invited_by: null }]);
    expect(printed).toContain(rows[0].id);

    const link = await lastLink(svc, email);
    expect(printed).not.toContain(link);
    const enrolment = await callConsole(svc, '/access/enrolment', { body: { link } });
    expect(await enrolment.json()).toMatchObject({ name: 'Julián Rojas', email });
    const actions = await svc.owner.query('SELECT kind, actor_operator_id FROM operator_actions WHERE operator_id = $1', [rows[0].id]);
    expect(actions.rows).toEqual([{ kind: 'INVITED', actor_operator_id: null }]);
  });

  it('refuses an email that is already an operator\'s, saying what to use, and changes nothing', async () => {
    const o = await activeOperator(svc);
    await expect(run(['create', '--name', 'Otra persona', '--email', o.email.toUpperCase()], svc.configuration)).rejects.toThrow('operator:restart');
    expect(await operatorMail(svc, o.email)).toHaveLength(1);
    await expect(enter(svc, o)).resolves.toBeDefined();
  });

  it('restarts a lone operator: password, phone and sessions are gone and a new link is on its way', async () => {
    const o = await activeOperator(svc);
    const s = await enter(svc, o);
    const printed = await run(['restart', '--email', ` ${o.email.toUpperCase()}`], svc.configuration);
    expect((await renew(svc, s.sessionToken)).status).toBe(401);
    const { rows } = await svc.owner.query('SELECT state, password_hash, totp_secret FROM operators WHERE id = $1', [o.id]);
    expect(rows).toEqual([{ state: 'INVITED', password_hash: null, totp_secret: null }]);
    const link = await lastLink(svc, o.email);
    expect(printed).not.toContain(link);
    const { key } = (await (await callConsole(svc, '/access/enrolment', { body: { link } })).json()) as { key: string };
    expect(key).not.toBe(o.key);
  });

  it('says so when there is nobody to restart, or the words are wrong', async () => {
    await expect(run(['restart', '--email', 'nobody@example.test'], svc.configuration)).rejects.toThrow('operator:create');
    for (const args of [[], ['create', '--email', 'a@example.test'], ['create', '--name', 'A', '--email', 'not-an-email'], ['delete', '--email', 'a@example.test']]) {
      await expect(run(args, svc.configuration)).rejects.toThrow('usage');
    }
  });
});
