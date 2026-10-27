import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';

/**
 * SC-007, US8 AS-1-AS-3, FR-027, research R-004, R-006: every sign-in
 * refusal class answers the same status and body, and costs the same time -
 * so neither the answer nor a stopwatch tells a caller why it failed, which
 * would be a fact about a person.
 *
 * Bodies are compared with the per-request correlation id removed; it is
 * present, and random, in every one of them.
 *
 * The lockout threshold is raised for this suite so the wrong-password class
 * can be sampled fifty times without becoming the locked class.
 */
const ROUNDS = 50;
const TOLERANCE = 0.2;

type Party = Gym & { secret: string };
type Attempt = () => Promise<Response>;

describe('enumeration: sign-in', () => {
  let svc: RunningService;
  let classes: Array<[string, Attempt]>;
  let reference: Attempt;

  beforeAll(async () => {
    svc = await RunningService.start({ LOCKOUT_THRESHOLD: '100000' });

    const live = await svc.activatedOwner();
    const locked = await svc.activatedOwner();
    await svc.owner.query("UPDATE credentials SET locked_until = now() + interval '1 hour' WHERE staff_id = $1", [locked.owner.staffId]);
    const deactivated = await svc.activatedOwner();
    deactivated.owner.staffStatus = 'INACTIVE';
    deactivated.owner.active = false;
    await svc.owner.query('DELETE FROM credentials WHERE staff_id = $1', [deactivated.owner.staffId]);
    const suspended = await svc.activatedOwner();
    suspended.tenant.status = 'SUSPENDED';
    const incomplete = await svc.activatedOwner();
    incomplete.tenant.provisioningState = 'OWNER_PENDING';
    const neverSet = svc.gym();
    await svc.provisionOwner(neverSet);
    neverSet.tenant.provisioningState = 'COMPLETE';
    const client = svc.stubs.addStaff(live.tenant.tenantId, { staffId: null, staffStatus: null });

    const signIn = (g: Party | Gym, password: string, email = g.owner.email, slug = g.tenant.slug) => () =>
      svc.signIn(g, password, email, slug);

    reference = signIn(live, 'not the right secret');
    classes = [
      ['wrong password', reference],
      ['unknown short code', signIn(live, live.secret, live.owner.email, `no-such-gym-${randomUUID().slice(0, 6)}`)],
      ['unknown email', signIn(live, live.secret, `nobody-${randomUUID().slice(0, 6)}@example.test`)],
      ['client-only person', signIn(live, live.secret, client.email)],
      ['deactivated employee', signIn(deactivated, deactivated.secret)],
      ['never activated', signIn(neverSet, 'whatever they guess')],
      ['locked, right password', signIn(locked, locked.secret)],
      ['gym suspended, right password', signIn(suspended, suspended.secret)],
      ['provisioning incomplete, right password', signIn(incomplete, incomplete.secret)],
    ];
  });

  afterAll(() => svc.close());

  const body = async (res: Response) => {
    const parsed = (await res.json()) as Record<string, unknown>;
    expect(typeof parsed.correlationId).toBe('string');
    delete parsed.correlationId;
    return JSON.stringify(parsed);
  };

  it('every class answers 401 with the same body, byte for byte (SC-007)', async () => {
    const expected = await body(await reference());
    for (const [name, attempt] of classes) {
      const res = await attempt();
      expect({ name, status: res.status, contentType: res.headers.get('content-type') }).toEqual({
        name,
        status: 401,
        contentType: 'application/json; charset=utf-8',
      });
      expect({ name, body: await body(res) }).toEqual({ name, body: expected });
    }
  });

  it(`every class's median time is within ${TOLERANCE * 100}% of the wrong-password median`, async () => {
    const samples = new Map<string, number[]>(classes.map(([name]) => [name, []]));
    for (const [, attempt] of classes) await attempt(); // warm every path once
    // Round-robin, so drift in the machine's load falls on every class alike.
    for (let round = 0; round < ROUNDS; round++) {
      for (const [name, attempt] of classes) {
        const start = process.hrtime.bigint();
        await (await attempt()).arrayBuffer();
        samples.get(name)!.push(Number(process.hrtime.bigint() - start) / 1e6);
      }
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const ref = median(samples.get('wrong password')!);
    const report = classes.map(([name]) => ({ name, medianMs: Math.round(median(samples.get(name)!)), refMs: Math.round(ref) }));
    for (const r of report) {
      expect({ ...r, within: Math.abs(median(samples.get(r.name)!) - ref) / ref <= TOLERANCE }).toEqual({ ...r, within: true });
    }
  }, 600_000);
});
