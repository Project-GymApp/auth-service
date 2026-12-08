// The module object itself, not an import namespace: only it can be spied on.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const argon2 = require('argon2') as typeof import('argon2');
import { RunningService } from '../support/service';

/**
 * Sign-in behaviour behind the uniform 401 (FR-005, FR-008, FR-025, R-004,
 * R-006): lockout, what success records, and exactly one Argon2 verification per
 * request.
 */
describe('sign-in', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  const credential = async (staffId: string) =>
    (await svc.owner.query('SELECT failed_attempts, locked_until, last_login_at FROM credentials WHERE staff_id = $1', [staffId]))
      .rows[0];

  it('five wrong secrets lock it for the period; the right one is then refused; expiry starts afresh', async () => {
    const g = await svc.activatedOwner();
    for (let i = 1; i <= 4; i++) {
      expect((await svc.signIn(g, `wrong secret number ${i}`)).status).toBe(401);
      expect((await credential(g.owner.staffId!)).failed_attempts).toBe(i);
    }
    expect((await svc.signIn(g, 'wrong secret number 5')).status).toBe(401);
    const locked = await credential(g.owner.staffId!);
    const minutes = (locked.locked_until.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.9);
    expect(minutes).toBeLessThanOrEqual(15);

    // While locked: the right secret is refused, and attempts are not counted.
    expect((await svc.signIn(g, g.secret)).status).toBe(401);
    expect((await svc.signIn(g, 'still wrong while locked')).status).toBe(401);
    expect((await credential(g.owner.staffId!)).locked_until).toEqual(locked.locked_until);
    expect(await svc.w.metrics.scrape()).toMatch(new RegExp(`auth_lockouts_total\\{tenant="${g.tenant.tenantId}"\\} 1`));

    await svc.owner.query("UPDATE credentials SET locked_until = now() - interval '1 second' WHERE staff_id = $1", [g.owner.staffId]);
    expect((await svc.signIn(g, 'wrong after expiry')).status).toBe(401);
    expect(await credential(g.owner.staffId!)).toMatchObject({ failed_attempts: 1, locked_until: null });
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
  });

  it('success resets the failure count and records last_login_at (FR-005)', async () => {
    const g = await svc.activatedOwner();
    await svc.signIn(g, 'one wrong secret');
    await svc.signIn(g, 'two wrong secrets');
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
    const c = await credential(g.owner.staffId!);
    expect(c.failed_attempts).toBe(0);
    expect(Date.now() - c.last_login_at.getTime()).toBeLessThan(10_000);
  });

  it('exactly one Argon2 verification per request, on every path (R-006, 011 R-708)', async () => {
    const g = await svc.activatedOwner();
    const unset = svc.gym();
    await svc.provisionOwner(unset);
    unset.tenant.provisioningState = 'COMPLETE';

    const spy = jest.spyOn(argon2, 'verify');
    const paths: Array<[string, () => Promise<Response>]> = [
      ['success', () => svc.signIn(g, g.secret)],
      ['wrong secret', () => svc.signIn(g, 'not the secret at all')],
      ['unknown gym', () => svc.signIn(g, g.secret, g.owner.email, 'no-such-gym')],
      ['unknown person', () => svc.signIn(g, g.secret, 'nobody@example.test')],
      ['never set', () => svc.signIn(unset, 'anything at all here')],
      ['people down', async () => {
        svc.stubs.mode.people = 'refuse';
        try {
          return await svc.signIn(g, g.secret);
        } finally {
          svc.stubs.mode.people = 'answer';
        }
      }],
    ];
    try {
      for (const [name, attempt] of paths) {
        spy.mockClear();
        await attempt();
        expect({ name, verifications: spy.mock.calls.length }).toEqual({ name, verifications: 1 });
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('the submitted secret is never sent to another service (FR-025, AS-6)', async () => {
    const g = await svc.activatedOwner();
    svc.stubs.requests.length = 0;
    await svc.signIn(g, g.secret);
    expect(svc.stubs.requests.length).toBeGreaterThan(0);
    for (const r of svc.stubs.requests) expect(JSON.stringify(r)).not.toContain(g.secret);
  });
});
