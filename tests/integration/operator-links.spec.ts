import { activeOperator, bearer, callConsole, codeOf, enter, freshCode, invited, lastLink, operatorMail, renew } from '../support/operators';
import { RunningService } from '../support/service';
import { AccessService } from '../../src/operators/access.service';
import { OperatorsService } from '../../src/operators/operators.service';

/** The links emailed to operators, and changing a password (015 US4, FR-017, FR-018, FR-020, R-1106). */
describe('integration: an operator\'s own access', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  const set = (link: string, password: string, code: string, from?: string) => callConsole(svc, '/access', { body: { link, password, code }, from });
  const redeem = (link: string, password: string) => callConsole(svc, '/recovery/redeem', { body: { link, password } });
  const recover = async (email: string, from?: string) => {
    const res = await callConsole(svc, '/recovery', { body: { email }, from });
    await svc.l.operator.get(AccessService).drained();
    return res;
  };
  const kinds = async (email: string) => (await operatorMail(svc, email)).map((m) => m.type);

  describe('the invitation', () => {
    it('shows whose it is and the same key on every reload', async () => {
      const o = await invited(svc);
      const again = await callConsole(svc, '/access/enrolment', { body: { link: o.link } });
      expect(await again.json()).toEqual({
        name: o.name,
        email: o.email,
        key: o.key,
        uri: `otpauth://totp/Virtue:${encodeURIComponent(o.email)}?secret=${o.key}&issuer=Virtue`,
      });
    });

    it('sets password and phone together, enters, and is used', async () => {
      const o = await invited(svc);
      const res = await set(o.link, o.password, codeOf(o.key));
      expect(res.status).toBe(200);
      const s = (await res.json()) as { accessToken: string };
      expect((await callConsole(svc, '/me', { headers: bearer(s) })).status).toBe(200);
      expect((await set(o.link, o.password, codeOf(o.key))).status).toBe(410);
      expect((await callConsole(svc, '/access/enrolment', { body: { link: o.link } })).status).toBe(410);
      // The code that proved the phone does not enter as well.
      expect((await callConsole(svc, '/session', { body: { email: o.email, password: o.password, code: codeOf(o.key) } })).status).toBe(401);
    });

    it('a short password or a wrong code changes nothing, and the link stays usable', async () => {
      const o = await invited(svc);
      const short = await set(o.link, 'short', codeOf(o.key));
      expect([short.status, ((await short.json()) as { type: string }).type]).toEqual([422, 'https://virtue.app/errors/secret-out-of-bounds']);
      const wrong = await set(o.link, o.password, codeOf(o.key, Date.now() - 3_600_000));
      expect([wrong.status, ((await wrong.json()) as { type: string }).type]).toEqual([422, 'https://virtue.app/errors/code-not-valid']);
      expect((await set(o.link, o.password, codeOf(o.key))).status).toBe(200);
    });

    it('two uses at once: one wins', async () => {
      const o = await invited(svc);
      const answers = await Promise.all([set(o.link, o.password, codeOf(o.key)), set(o.link, o.password, codeOf(o.key))]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 410]);
    });

    it('expires after 72 hours, and a restart replaces it', async () => {
      const o = await invited(svc);
      const { rows } = await svc.owner.query('SELECT expires_at FROM operator_links WHERE operator_id = $1', [o.id]);
      expect((rows[0].expires_at.getTime() - Date.now()) / 3_600_000).toBeCloseTo(72, 1);
      await svc.l.operator.get(OperatorsService).restart({ id: o.id }, null);
      expect((await set(o.link, o.password, codeOf(o.key))).status).toBe(410);
      const link = await lastLink(svc, o.email);
      await svc.owner.query('UPDATE operator_links SET expires_at = now() WHERE operator_id = $1', [o.id]);
      expect((await set(link, o.password, codeOf(o.key))).status).toBe(410);
    });

    it('is no recovery link, nor the other way round', async () => {
      const o = await invited(svc);
      expect((await redeem(o.link, o.password)).status).toBe(410);
      const active = await activeOperator(svc);
      await recover(active.email);
      expect((await callConsole(svc, '/access/enrolment', { body: { link: await lastLink(svc, active.email) } })).status).toBe(410);
    });
  });

  describe('recovery', () => {
    it('answers 202 for anyone, and writes only to an active operator', async () => {
      const waiting = await invited(svc);
      const active = await activeOperator(svc);
      for (const email of ['nobody-at-all@example.test', waiting.email, active.email.toUpperCase()]) {
        const res = await recover(email);
        expect([res.status, await res.text()]).toEqual([202, '']);
      }
      expect(await kinds('nobody-at-all@example.test')).toEqual([]);
      expect(await kinds(waiting.email)).toEqual(['OPERATOR_INVITATION']);
      expect(await kinds(active.email)).toEqual(['OPERATOR_INVITATION', 'OPERATOR_RECOVERY']);
    });

    it('sets the password only: sessions end, a notice is sent, and the code is still asked', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      await recover(o.email);
      const link = await lastLink(svc, o.email);
      expect((await redeem(link, 'too short')).status).toBe(422);
      const password = 'a recovered password';
      expect((await redeem(link, password)).status).toBe(204);
      expect((await redeem(link, password)).status).toBe(410);
      expect((await renew(svc, s.sessionToken)).status).toBe(401);
      expect((await kinds(o.email)).pop()).toBe('OPERATOR_PASSWORD_CHANGED');
      expect((await operatorMail(svc, o.email)).pop()).toEqual({ type: 'OPERATOR_PASSWORD_CHANGED', to: o.email, variables: { operatorName: o.name } });

      const code = await freshCode(svc, o);
      expect((await callConsole(svc, '/session', { body: { email: o.email, password, code: '000000' } })).status).toBe(401);
      expect((await callConsole(svc, '/session', { body: { email: o.email, password: o.password, code } })).status).toBe(401);
      expect((await callConsole(svc, '/session', { body: { email: o.email, password, code } })).status).toBe(200);
    });

    it('lifts the lock, so whoever was locked out by someone else gets back in', async () => {
      const o = await activeOperator(svc);
      await svc.owner.query("UPDATE operators SET locked_until = now() + interval '10 minutes' WHERE id = $1", [o.id]);
      await recover(o.email);
      await redeem(await lastLink(svc, o.email), 'a recovered password');
      await expect(enter(svc, { ...o, password: 'a recovered password' })).resolves.toBeDefined();
    });

    it('lasts 30 minutes, a second replaces the first, and three an hour is the limit', async () => {
      const o = await activeOperator(svc);
      await recover(o.email);
      const first = await lastLink(svc, o.email);
      const { rows } = await svc.owner.query("SELECT expires_at FROM operator_links WHERE operator_id = $1 AND kind = 'RECOVERY'", [o.id]);
      expect((rows[0].expires_at.getTime() - Date.now()) / 60_000).toBeCloseTo(30, 0);
      await recover(o.email);
      expect((await redeem(first, 'a recovered password')).status).toBe(410);
      for (let i = 0; i < 3; i++) expect((await recover(o.email)).status).toBe(202);
      expect((await kinds(o.email)).filter((k) => k === 'OPERATOR_RECOVERY')).toHaveLength(3);
    });

    it('20 an hour from one source, and past it still 202', async () => {
      const o = await activeOperator(svc);
      for (let i = 0; i < 20; i++) await recover(`nobody-${i}@example.test`, '192.0.2.40');
      expect((await recover(o.email, '192.0.2.40')).status).toBe(202);
      expect(await kinds(o.email)).toEqual(['OPERATOR_INVITATION']);
    });
  });

  it('30 link requests an hour from one source, over the three routes together, then 429 saying when', async () => {
    const from = '192.0.2.50';
    for (let i = 0; i < 10; i++) {
      for (const path of ['/access/enrolment', '/access', '/recovery/redeem']) {
        const body = { link: 'x', ...(path === '/access/enrolment' ? {} : { password: 'whatever it is' }), ...(path === '/access' ? { code: '000000' } : {}) };
        expect((await callConsole(svc, path, { body, from })).status).toBe(410);
      }
    }
    const res = await callConsole(svc, '/access/enrolment', { body: { link: 'x' }, from });
    expect(res.status).toBe(429);
    const seconds = Number(res.headers.get('retry-after'));
    expect(seconds).toBeGreaterThan(3500);
    expect(seconds).toBeLessThanOrEqual(3600);
  });

  describe('changing it from inside', () => {
    const change = (s: { accessToken: string }, currentPassword: string, newPassword: string) =>
      callConsole(svc, '/me/password', { body: { currentPassword, newPassword }, headers: bearer(s) });

    it('ends the other sessions, not this one, and is notified', async () => {
      const o = await activeOperator(svc);
      const [here, elsewhere] = [await enter(svc, o), await enter(svc, o)];
      expect((await change(here, o.password, 'a changed password')).status).toBe(204);
      expect((await renew(svc, here.sessionToken)).status).toBe(200);
      expect((await renew(svc, elsewhere.sessionToken)).status).toBe(401);
      expect((await kinds(o.email)).pop()).toBe('OPERATOR_PASSWORD_CHANGED');
      const { rows } = await svc.owner.query("SELECT kind, actor_operator_id FROM operator_actions WHERE operator_id = $1 ORDER BY occurred_at", [o.id]);
      expect(rows).toEqual([
        { kind: 'INVITED', actor_operator_id: null },
        { kind: 'ACCESS_SET', actor_operator_id: o.id },
        { kind: 'PASSWORD_CHANGED', actor_operator_id: o.id },
      ]);
      await expect(enter(svc, { ...o, password: 'a changed password' })).resolves.toBeDefined();
    });

    it('a wrong current password counts towards the lock, and a locked account cannot be probed', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      for (let i = 0; i < 5; i++) expect((await change(s, `wrong ${i}`, 'a changed password')).status).toBe(401);
      expect((await change(s, o.password, 'a changed password')).status).toBe(401);
      expect((await change(s, o.password, 'short')).status).toBe(422);
    });
  });
});
