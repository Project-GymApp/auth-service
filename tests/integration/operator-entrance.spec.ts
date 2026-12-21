import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { activeOperator, bearer, callConsole, codeOf, enter, freshCode, invited, renew } from '../support/operators';
import { RunningService } from '../support/service';

/** Entering the console, its session and its limits (015 US4, FR-015 to FR-019, R-1103, R-1104). */
describe('integration: the console\'s entrance', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  const attempt = (o: { email: string; password: string }, code: string, from?: string) =>
    callConsole(svc, '/session', { body: { email: o.email, password: o.password, code }, from });
  const attempts = async (id: string) => (await svc.owner.query('SELECT failed_attempts, locked_until FROM operators WHERE id = $1', [id])).rows[0];

  it('email, password and a code from the phone let the operator in, with a 45-second token of their own', async () => {
    const o = await activeOperator(svc);
    const res = await attempt({ ...o, email: ` ${o.email.toUpperCase()} ` }, await freshCode(svc, o));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { accessToken: string; endsAt: string };
    expect(body).toEqual({
      sessionToken: expect.stringMatching(/^[\w-]{43}$/),
      accessToken: expect.any(String),
      expiresIn: 45,
      operator: { id: o.id, name: o.name, email: o.email },
      endsAt: expect.any(String),
    });
    expect((Date.parse(body.endsAt) - Date.now()) / 3_600_000).toBeCloseTo(12, 1);
    const jwks = await (await svc.api('/internal/v1/.well-known/jwks.json')).json();
    const { payload, protectedHeader } = await jwtVerify(body.accessToken, createLocalJWKSet(jwks as never), { audience: 'virtue-console' });
    expect(protectedHeader.typ).toBe('op+jwt');
    expect(payload).toMatchObject({ sub: o.id, token_use: 'operator' });
  });

  it('a wrong password, a wrong code, an unknown email and an invited person are one 401', async () => {
    const o = await activeOperator(svc);
    const waiting = await invited(svc);
    const answers = [
      await attempt({ ...o, password: 'not their password' }, await freshCode(svc, o)),
      await attempt(o, codeOf(o.key, Date.now() - 3_600_000)),
      await attempt({ ...o, email: `nobody-${randomUUID()}@example.test` }, codeOf(o.key)),
      await attempt(waiting, codeOf(waiting.key)),
    ];
    const bodies = await Promise.all(answers.map(async (r) => ({ ...((await r.json()) as object), correlationId: null })));
    expect(answers.map((r) => r.status)).toEqual([401, 401, 401, 401]);
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    expect(bodies[0]).toMatchObject({ type: 'https://virtue.app/errors/invalid-credentials' });
  });

  it('a code enters once: the same one again, an older one, or two at the same time let nobody else in', async () => {
    const o = await activeOperator(svc);
    const code = await freshCode(svc, o);
    const both = await Promise.all([attempt(o, code), attempt(o, code)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
    expect((await attempt(o, code)).status).toBe(401);
    expect((await attempt(o, codeOf(o.key, Date.now() - 30_000))).status).toBe(401);
  });

  it('five failures lock the account for 15 minutes, right details included; then it opens and counts afresh', async () => {
    const o = await activeOperator(svc);
    for (let i = 0; i < 5; i++) expect((await attempt({ ...o, password: `wrong ${i}` }, codeOf(o.key))).status).toBe(401);
    const { locked_until } = await attempts(o.id);
    expect((locked_until.getTime() - Date.now()) / 60_000).toBeCloseTo(15, 0);
    expect((await attempt(o, await freshCode(svc, o))).status).toBe(401);
    expect((await attempts(o.id)).failed_attempts).toBe(0);

    await svc.owner.query("UPDATE operators SET locked_until = now() - interval '1 second' WHERE id = $1", [o.id]);
    expect((await attempt({ ...o, password: 'wrong again' }, codeOf(o.key))).status).toBe(401);
    expect((await attempts(o.id)).failed_attempts).toBe(1);
    expect((await attempt(o, await freshCode(svc, o))).status).toBe(200);
    expect(await attempts(o.id)).toEqual({ failed_attempts: 0, locked_until: null });
  });

  it('a wrong code counts as a failure too', async () => {
    const o = await activeOperator(svc);
    await attempt(o, codeOf(o.key, Date.now() - 3_600_000));
    expect((await attempts(o.id)).failed_attempts).toBe(1);
  });

  it('30 attempts an hour from one source, then the same 401 even with the right details', async () => {
    const o = await activeOperator(svc);
    const from = '192.0.2.30';
    for (let i = 0; i < 30; i++) await attempt({ email: `nobody-${i}@example.test`, password: 'x' }, '000000', from);
    const refused = await attempt(o, await freshCode(svc, o), from);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ type: 'https://virtue.app/errors/invalid-credentials' });
    expect((await attempt(o, await freshCode(svc, o), '192.0.2.31')).status).toBe(200);
  });

  describe('the session', () => {
    it('renews with the same token as often as it is asked, two at once included', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      const answers = await Promise.all([renew(svc, s.sessionToken), renew(svc, s.sessionToken)]);
      for (const r of answers) {
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ accessToken: expect.any(String), expiresIn: 45, operator: { id: o.id, name: o.name, email: o.email }, endsAt: s.endsAt });
      }
    });

    const ends: Array<[string, (o: { id: string }, sessionToken: string) => Promise<unknown>]> = [
      ['signing out', (_o, sessionToken) => callConsole(svc, '/session/end', { body: { sessionToken } })],
      ['30 minutes unused', (o) => svc.owner.query("UPDATE operator_sessions SET last_used_at = now() - interval '30 minutes' WHERE operator_id = $1", [o.id])],
      ['12 hours', (o) => svc.owner.query('UPDATE operator_sessions SET ends_at = now() WHERE operator_id = $1', [o.id])],
      ['the operator being deactivated', (o) => svc.owner.query("UPDATE operators SET state = 'DEACTIVATED', password_hash = NULL, totp_secret = NULL WHERE id = $1", [o.id])],
    ];
    it.each(ends)('ends on %s, with one answer', async (_why, end) => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      await end(o, s.sessionToken);
      const res = await renew(svc, s.sessionToken);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ type: 'https://virtue.app/errors/session-ended' });
    });

    it('29 minutes unused is still inside, and using it starts the count again', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      await svc.owner.query("UPDATE operator_sessions SET last_used_at = now() - interval '29 minutes' WHERE operator_id = $1", [o.id]);
      expect((await renew(svc, s.sessionToken)).status).toBe(200);
      const { rows } = await svc.owner.query('SELECT max(last_used_at) AS used FROM operator_sessions WHERE operator_id = $1', [o.id]);
      expect(Date.now() - rows[0].used.getTime()).toBeLessThan(5000);
    });

    it('near its end, the access token never outlives it', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      await svc.owner.query("UPDATE operator_sessions SET ends_at = now() + interval '20 seconds' WHERE operator_id = $1", [o.id]);
      const { expiresIn } = (await (await renew(svc, s.sessionToken)).json()) as { expiresIn: number };
      expect(expiresIn).toBeLessThanOrEqual(20);
    });

    it('ending answers 204 whether or not there was one', async () => {
      expect((await callConsole(svc, '/session/end', { body: { sessionToken: 'never-issued' } })).status).toBe(204);
    });

    it('"me" says who and until when, and stops the moment the session does', async () => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      const res = await callConsole(svc, '/me', { headers: bearer(s) });
      expect(await res.json()).toEqual({ id: o.id, name: o.name, email: o.email, session: { startedAt: expect.any(String), endsAt: s.endsAt } });
      await callConsole(svc, '/session/end', { body: { sessionToken: s.sessionToken } });
      expect((await callConsole(svc, '/me', { headers: bearer(s) })).status).toBe(401);
    });
  });

  it('stores neither the session token nor the phone\'s key as they are', async () => {
    const o = await activeOperator(svc);
    const s = await enter(svc, o);
    const { rows } = await svc.owner.query(
      'SELECT o.*, l.*, s.* FROM operators o JOIN operator_links l ON l.operator_id = o.id JOIN operator_sessions s ON s.operator_id = o.id WHERE o.id = $1',
      [o.id],
    );
    const stored = rows.map((r) => Object.values(r).map((v) => (Buffer.isBuffer(v) ? v.toString('latin1') : String(v))).join('|')).join('\n');
    for (const secret of [s.sessionToken, o.key, o.password]) expect(stored).not.toContain(secret);
  });
});
