import { randomUUID } from 'node:crypto';
import { expectConforms } from '../support/openapi';
import { type TestOperator, type TestSession, activeOperator, bearer, callConsole, codeOf, enter, freshCode, lastLink, operatorMail, renew } from '../support/operators';
import { RunningService } from '../support/service';

/** Operators looking after who is one (015 US8, FR-022, R-1107). */
interface Shown {
  id: string;
  state: string;
  actions?: { kind: string; actor: unknown }[];
  [field: string]: unknown;
}

describe('integration: operators look after who is an operator', () => {
  let svc: RunningService;
  let julian: TestOperator & { session: TestSession };
  beforeAll(async () => {
    svc = await RunningService.start();
    julian = await inside();
  });
  afterAll(() => svc.close());

  async function inside() {
    const o = await activeOperator(svc);
    return { ...o, session: await enter(svc, o) };
  }

  const ask = async (who: { session: TestSession }, path: string, body?: unknown) => {
    const res = await callConsole(svc, `/operators${path}`, { method: body ? 'POST' : 'GET', body, headers: bearer(who.session) });
    // Every answer of this file is one the document declares, field by field.
    const documented = `/operator/v1/operators${path.replace(/^\/[^/]+/, '/{operatorId}')}`;
    return { status: res.status, body: (await expectConforms(res, body ? 'post' : 'get', documented)) as Shown };
  };
  const slug = ({ status, body }: { status: number; body: Shown }) => `${status} ${String(body.type).split('/').pop()}`;
  const by = (o: { id: string }) => ({ type: 'OPERATOR', id: o.id });
  const activeAmong = async (...who: { id: string }[]) =>
    (await svc.owner.query("SELECT count(*)::int AS n FROM operators WHERE state = 'ACTIVE' AND id = ANY ($1)", [who.map((o) => o.id)])).rows[0].n as number;

  it('invites by email: the answer has no link, and the person enters only after setting both', async () => {
    const email = `Sofia-${randomUUID()}@example.test`;
    const invited = await ask(julian, '', { name: '  Sofía Mesa ', email: ` ${email} ` });
    expect(invited).toMatchObject({ status: 201, body: { name: 'Sofía Mesa', email, state: 'INVITED', invitedBy: by(julian), lastEnteredAt: null } });
    const link = await lastLink(svc, email);
    expect(JSON.stringify(invited.body)).not.toContain(link);

    const { key } = (await (await callConsole(svc, '/access/enrolment', { body: { link } })).json()) as { key: string };
    const sofia = { id: invited.body.id, name: 'Sofía Mesa', email, key, password: `secret of ${randomUUID()}` };
    expect((await callConsole(svc, '/access', { body: { link, password: sofia.password, code: codeOf(key) } })).status).toBe(200);
    await enter(svc, sofia);

    const detail = await ask(julian, `/${sofia.id}`);
    expect(detail.body).toMatchObject({
      state: 'ACTIVE',
      lastEnteredAt: expect.any(String),
      actions: [{ kind: 'ACCESS_SET', actor: by(sofia) }, { kind: 'INVITED', actor: by(julian) }],
    });
    const { body } = await ask(julian, '');
    expect((body.items as Shown[]).map((o) => o.id)).toEqual(expect.arrayContaining([julian.id, sofia.id]));
    // What nobody sees of another: password, phone and links, whatever they are called.
    expect(JSON.stringify([body, detail.body])).not.toMatch(/password_?hash|totp|secret|link/i);

    expect(slug(await ask(julian, '', { name: 'Otra', email: email.toUpperCase() }))).toBe('409 operator-exists');
    expect(await operatorMail(svc, email)).toHaveLength(1);
    expect((await ask(julian, '', { name: ' ', email: 'no es un correo' })).status).toBe(400);
  });

  it('restarts an access: sessions, password, phone and links die, and a new link goes out', async () => {
    const sofia = await inside();
    await callConsole(svc, '/recovery', { body: { email: sofia.email } });
    const restarted = await ask(julian, `/${sofia.id}/restart`, {});
    expect(restarted).toMatchObject({ status: 200, body: { id: sofia.id, state: 'INVITED' } });
    expect((await renew(svc, sofia.session.sessionToken)).status).toBe(401);
    expect((await callConsole(svc, '/session', { body: { email: sofia.email, password: sofia.password, code: codeOf(sofia.key) } })).status).toBe(401);
    const { key } = (await (await callConsole(svc, '/access/enrolment', { body: { link: await lastLink(svc, sofia.email) } })).json()) as { key: string };
    expect(key).not.toBe(sofia.key);
  });

  it('deactivates: out at once, links dead, name kept, and only a restart brings them back', async () => {
    const sofia = await inside();
    const laura = await ask(sofia, '', { name: 'Laura', email: `laura-${randomUUID()}@example.test` });
    const out = await ask(julian, `/${sofia.id}/deactivate`, {});
    expect(out).toMatchObject({ status: 200, body: { state: 'DEACTIVATED', name: sofia.name } });
    // Her access token still has seconds to live; nothing here takes it any more.
    for (const [path, body] of [['', undefined], [`/${julian.id}`, undefined], ['', { name: 'X', email: 'x@example.test' }], [`/${julian.id}/deactivate`, {}], [`/${julian.id}/restart`, {}]] as const) {
      expect((await ask(sofia, path, body)).status).toBe(401);
    }
    expect((await renew(svc, sofia.session.sessionToken)).status).toBe(401);
    expect((await callConsole(svc, '/session', { body: { email: sofia.email, password: sofia.password, code: await freshCode(svc, sofia) } })).status).toBe(401);
    expect((await ask(julian, `/${laura.body.id}`)).body.actions).toMatchObject([{ kind: 'INVITED', actor: by(sofia) }]);

    expect(slug(await ask(julian, `/${sofia.id}/deactivate`, {}))).toBe('409 already-deactivated');
    expect(slug(await ask(julian, '', { name: sofia.name, email: sofia.email }))).toBe('409 operator-exists');
    expect((await ask(julian, `/${sofia.id}/restart`, {})).body.state).toBe('INVITED');
    expect((await ask(julian, `/${sofia.id}`)).body.actions!.map((a) => a.kind)).toEqual(['RESTARTED', 'DEACTIVATED', 'ACCESS_SET', 'INVITED']);
  });

  it('an invitation dies with its operator', async () => {
    const { body } = await ask(julian, '', { name: 'Laura', email: `laura-${randomUUID()}@example.test` });
    const link = await lastLink(svc, String(body.email));
    await ask(julian, `/${body.id}/deactivate`, {});
    expect((await callConsole(svc, '/access/enrolment', { body: { link } })).status).toBe(410);
  });

  it('is never done to oneself, nor to nobody', async () => {
    for (const what of ['restart', 'deactivate']) {
      expect(slug(await ask(julian, `/${julian.id}/${what}`, {}))).toBe('409 not-yourself');
      for (const id of [randomUUID(), 'nadie']) expect((await ask(julian, `/${id}/${what}`, {})).status).toBe(404);
    }
    expect((await ask(julian, `/${randomUUID()}`)).status).toBe(404);
    expect((await renew(svc, julian.session.sessionToken)).status).toBe(200);
  });

  it('two who shut each other out at the same time always leave one inside, 50 times', async () => {
    let [a, b] = [await inside(), await inside()];
    for (let i = 0; i < 50; i++) {
      const [what, other] = [['deactivate', 'restart'][i % 2], ['deactivate', 'restart'][(i >> 1) % 2]];
      const answers = await Promise.all([ask(a, `/${b.id}/${what}`, {}), ask(b, `/${a.id}/${other}`, {})]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 401]);
      expect(await activeAmong(a, b)).toBe(1);
      const { rows } = await svc.owner.query("SELECT count(*)::int AS n FROM operator_actions WHERE operator_id = ANY ($1) AND kind IN ('RESTARTED', 'DEACTIVATED')", [[a.id, b.id]]);
      expect(rows[0].n).toBe(1);
      [a, b] = [answers[0].status === 200 ? a : b, await inside()];
      await svc.owner.query('DELETE FROM operator_actions WHERE operator_id = $1', [a.id]);
    }
  }, 240_000);
});
