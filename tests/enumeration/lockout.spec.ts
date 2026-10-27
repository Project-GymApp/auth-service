import { RunningService } from '../support/service';

/**
 * US8 AS-5, AS-7, SC-032, FR-008: after the threshold a credential stops
 * yielding verification attempts for the stated period - the right password
 * included - success resets the count, and the count lives in this service
 * and nowhere else.
 */
describe('enumeration: lockout', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start({ LOCKOUT_THRESHOLD: '3', LOCKOUT_MINUTES: '7' });
  });

  afterAll(() => svc.close());

  const state = async (staffId: string) =>
    (await svc.owner.query('SELECT failed_attempts, locked_until FROM credentials WHERE staff_id = $1', [staffId])).rows[0] as {
      failed_attempts: number;
      locked_until: Date | null;
    };

  const strip = async (res: Response) => {
    const b = (await res.json()) as Record<string, unknown>;
    delete b.correlationId;
    return b;
  };

  it('AS-5, SC-032: after the configured threshold, the right password is refused for the configured period, uncounted', async () => {
    const g = await svc.activatedOwner();
    const wrong = await strip(await svc.signIn(g, 'wrong secret one'));
    await svc.signIn(g, 'wrong secret two');
    await svc.signIn(g, 'wrong secret three');

    const locked = await state(g.owner.staffId!);
    const minutes = (locked.locked_until!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(6.9);
    expect(minutes).toBeLessThanOrEqual(7);

    const right = await svc.signIn(g, g.secret);
    expect(right.status).toBe(401);
    expect(await strip(right)).toEqual(wrong); // indistinguishable from a wrong password
    expect(await state(g.owner.staffId!)).toEqual(locked); // no attempt was counted against it
  });

  it('AS-7: a success after failures resets the count', async () => {
    const g = await svc.activatedOwner();
    await svc.signIn(g, 'wrong secret one');
    await svc.signIn(g, 'wrong secret two');
    expect((await state(g.owner.staffId!)).failed_attempts).toBe(2);
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
    expect(await state(g.owner.staffId!)).toEqual({ failed_attempts: 0, locked_until: null });
    // The run starts again from zero: two more failures do not lock.
    await svc.signIn(g, 'wrong secret three');
    await svc.signIn(g, 'wrong secret four');
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
  });

  it('the count is kept here and nowhere else: nothing about it is sent or published', async () => {
    const g = await svc.activatedOwner();
    svc.stubs.requests.length = 0;
    for (let i = 0; i < 4; i++) await svc.signIn(g, `wrong secret ${i}`);

    for (const r of svc.stubs.requests) {
      if (r.service === 'people') {
        expect(r.path).toBe('/internal/v1/people/resolve-login');
        expect(Object.keys(JSON.parse(r.body)).sort()).toEqual(['email', 'tenantId']);
      } else {
        expect(r.method).toBe('GET');
        expect(r.body).toBe('');
      }
    }
    const events = (await svc.notices(g.tenant.tenantId)).map((n) => n.eventType);
    expect(events.sort()).toEqual(['auth.credential.created', 'auth.secret.changed']);
  });
});
