import { RunningService, type Gym } from '../support/service';

/**
 * SC-008, US8 AS-4, AS-6, FR-014, research R-008: every recovery request
 * answers alike - registered or not, a client, a former employee, an unknown
 * gym, a rate-limited repeat, People or Organization or the broker down - in
 * status, headers, body and time. The answer is sent before any work starts,
 * so there is nothing for the work to leak into.
 *
 * Responses here are a few milliseconds, where 20% is below scheduler jitter,
 * so the time bound is 20% or 5 ms, whichever is larger.
 */
const ROUNDS = 30;
const TOLERANCE = 0.2;
const FLOOR_MS = 5;

/** The response, and how long the request alone took - set-up and drain excluded. */
type Attempt = () => Promise<{ res: Response; ms: number }>;

describe('enumeration: recovery', () => {
  let svc: RunningService;
  let classes: Array<[string, Attempt]>;
  let issuedTo: Gym;
  let quiet: Gym[];

  beforeAll(async () => {
    // Per-origin limit lifted: every request here comes from one address.
    svc = await RunningService.start({ RECOVERY_PER_ORIGIN_PER_HOUR: '100000' });

    const registered = await svc.activatedOwner();
    const limited = await svc.activatedOwner();
    for (let i = 0; i < 3; i++) await svc.recover(limited);
    const former = await svc.activatedOwner();
    await svc.owner.query('DELETE FROM credentials WHERE staff_id = $1', [former.owner.staffId]);
    former.owner.staffStatus = 'INACTIVE';
    const unregistered = await svc.activatedOwner();
    const client = svc.stubs.addStaff(unregistered.tenant.tenantId, { staffId: null, staffStatus: null });
    issuedTo = registered;
    quiet = [former, unregistered];

    const recover = (tenantSlug: string, email: string, around?: { before: () => unknown; after: () => unknown }) => async () => {
      await around?.before();
      try {
        const start = process.hrtime.bigint();
        const res = await svc.api('/api/v1/auth/recovery', { method: 'POST', body: { tenantSlug, email } });
        const body = await res.arrayBuffer();
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        return { res: new Response(body.byteLength ? body : null, { status: res.status, headers: res.headers }), ms };
      } finally {
        await svc.w.recovery.drained();
        await around?.after();
      }
    };
    const down = (service: 'people' | 'organization') => ({
      before: () => (svc.stubs.mode[service] = 'refuse'),
      after: () => (svc.stubs.mode[service] = 'answer'),
    });

    classes = [
      ['registered', recover(registered.tenant.slug, registered.owner.email)],
      ['unregistered', recover(unregistered.tenant.slug, 'nobody-at-all@example.test')],
      ['client-only', recover(unregistered.tenant.slug, client.email)],
      ['deactivated employee', recover(former.tenant.slug, former.owner.email)],
      ['unknown short code', recover('no-such-gym-anywhere', registered.owner.email)],
      ['rate-limited repeat', recover(limited.tenant.slug, limited.owner.email)],
      ['People down', recover(registered.tenant.slug, registered.owner.email, down('people'))],
      ['Organization down', recover(registered.tenant.slug, registered.owner.email, down('organization'))],
      [
        'broker down',
        recover(registered.tenant.slug, registered.owner.email, {
          before: () => svc.w.broker.stop(),
          after: () => svc.w.broker.start(),
        }),
      ],
    ];
  });

  afterAll(() => svc.close());

  /** Everything a caller can see, but the date. */
  async function visible(res: Response): Promise<string> {
    const headers = [...res.headers.entries()].filter(([k]) => !['date', 'traceparent'].includes(k)).sort();
    return JSON.stringify({ status: res.status, headers, body: await res.text() });
  }

  it('every case answers 202, with the same headers and the same (empty) body', async () => {
    const expected = await visible((await classes[0][1]()).res);
    expect(JSON.parse(expected).status).toBe(202);
    for (const [name, attempt] of classes) {
      expect({ name, seen: await visible((await attempt()).res) }).toEqual({ name, seen: expected });
    }
  });

  it('...and only the registered, unthrottled case issued anything', async () => {
    expect((await svc.pendingDeliveries(issuedTo.tenant.tenantId)).some((d) => d.type === 'PASSWORD_RECOVERY')).toBe(true);
    for (const g of quiet) {
      expect((await svc.pendingDeliveries(g.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_RECOVERY')).toEqual([]);
    }
  });

  it(`every case's median time is within ${TOLERANCE * 100}% (or ${FLOOR_MS} ms) of the registered case's`, async () => {
    const samples = new Map<string, number[]>(classes.map(([name]) => [name, []]));
    for (let round = 0; round < ROUNDS; round++) {
      for (const [name, attempt] of classes) samples.get(name)!.push((await attempt()).ms);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const ref = median(samples.get('registered')!);
    for (const [name] of classes) {
      const m = median(samples.get(name)!);
      expect({ name, medianMs: m.toFixed(1), refMs: ref.toFixed(1), within: Math.abs(m - ref) <= Math.max(ref * TOLERANCE, FLOOR_MS) }).toEqual({
        name,
        medianMs: m.toFixed(1),
        refMs: ref.toFixed(1),
        within: true,
      });
    }
  }, 600_000);
});
