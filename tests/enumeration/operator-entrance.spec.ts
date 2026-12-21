import { randomUUID } from 'node:crypto';
import { activeOperator, callConsole, codeOf, freshCode, invited, type TestOperator } from '../support/operators';
import { RunningService } from '../support/service';

/**
 * 015 SC-006: nothing in an entrance refusal - body, headers or time - tells
 * why. Every class is one 401 after one hash and the same floor.
 */
const ROUNDS = 20;
const TOLERANCE = 0.2;

describe('enumeration: the console\'s entrance', () => {
  let svc: RunningService;
  let classes: Array<[string, () => Promise<Response>]>;

  beforeAll(async () => {
    // Raised so the wrong-password class can be sampled without becoming the locked one.
    svc = await RunningService.start({ LOCKOUT_THRESHOLD: '100000' });
    const live = await activeOperator(svc);
    const locked = await activeOperator(svc);
    await freshCode(svc, locked);
    await svc.owner.query("UPDATE operators SET locked_until = now() + interval '1 hour' WHERE id = $1", [locked.id]);
    const used = await activeOperator(svc);
    // Every code this suite can send was already used.
    await svc.owner.query('UPDATE operators SET totp_last_step = $2 WHERE id = $1', [used.id, Math.floor(Date.now() / 30_000) + 100]);
    const waiting = await invited(svc);
    const gone = await activeOperator(svc);
    await svc.owner.query("UPDATE operators SET state = 'DEACTIVATED', password_hash = NULL, totp_secret = NULL WHERE id = $1", [gone.id]);

    const attempt = (o: TestOperator, over: { email?: string; password?: string; code?: () => string } = {}, from?: string) => () =>
      callConsole(svc, '/session', { body: { email: over.email ?? o.email, password: over.password ?? o.password, code: (over.code ?? (() => codeOf(o.key)))() }, from });
    const spent = '192.0.2.60';
    for (let i = 0; i < 30; i++) await attempt(live, { email: `nobody-${i}@example.test` }, spent)();

    classes = [
      ['wrong password', attempt(live, { password: 'not the right password' })],
      ['wrong code', attempt(live, { code: () => codeOf(live.key, Date.now() - 3_600_000) })],
      ['used code', attempt(used, { code: () => codeOf(used.key) })],
      ['unknown email', attempt(live, { email: `nobody-${randomUUID()}@example.test` })],
      ['invited', attempt(waiting)],
      ['deactivated', attempt(gone)],
      ['locked, right details', attempt(locked)],
      ['source over its limit', attempt(live, {}, spent)],
    ];
  });

  afterAll(() => svc.close());

  it('every class is the same 401, byte for byte', async () => {
    const visible = async (res: Response) => {
      const headers = [...res.headers.entries()].filter(([k]) => !['date', 'traceparent', 'etag'].includes(k)).sort();
      const { correlationId, ...body } = (await res.json()) as Record<string, unknown>;
      expect(typeof correlationId).toBe('string');
      return JSON.stringify({ status: res.status, headers, body });
    };
    const expected = await visible(await classes[0][1]());
    expect(expected).toContain('"status":401');
    for (const [name, attempt] of classes) expect({ name, seen: await visible(await attempt()) }).toEqual({ name, seen: expected });
  });

  it(`every class's median time is within ${TOLERANCE * 100}% of the wrong-password median`, async () => {
    const samples = new Map<string, number[]>(classes.map(([name]) => [name, []]));
    for (let round = 0; round < ROUNDS; round++) {
      for (const [name, attempt] of classes) {
        const start = performance.now();
        await (await attempt()).arrayBuffer();
        samples.get(name)!.push(performance.now() - start);
      }
    }
    const median = (name: string) => [...samples.get(name)!].sort((a, b) => a - b)[ROUNDS / 2];
    const ref = median('wrong password');
    const outside = classes.map(([name]) => ({ name, ms: Math.round(median(name)), ref: Math.round(ref) })).filter((r) => Math.abs(r.ms - ref) / ref > TOLERANCE);
    expect(outside).toEqual([]);
  }, 300_000);
});
