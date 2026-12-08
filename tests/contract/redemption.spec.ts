import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * POST /api/v1/auth/secret against openapi/auth.yaml (FR-009, FR-010,
 * FR-017, FR-020, research R-008).
 *
 * Every refusal of the capability - used, expired, superseded, unknown, or the
 * address not its own person's - is one 401 with one body.
 */
const PATH = '/api/v1/auth/secret';
const SECRET = 'correct horse battery staple';

describe('contract: setting a secret through a capability', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  async function provisioned(): Promise<Gym & { capability: string }> {
    const gym = svc.gym();
    expect((await svc.provisionOwner(gym)).status).toBe(200);
    return { ...gym, capability: await svc.latestCapability(gym.tenant.tenantId) };
  }

  const redeem = (g: Gym & { capability: string }, over: Record<string, string> = {}) =>
    svc.api(PATH, {
      method: 'POST',
      body: { tenantSlug: g.tenant.slug, capability: g.capability, email: g.owner.email, secret: SECRET, ...over },
    });

  /** A 401 body with the per-request fields removed, for comparison across cases. */
  async function refusal(res: Response): Promise<unknown> {
    expect(res.status).toBe(401);
    const body = (await expectConforms(res, 'post', PATH)) as Record<string, unknown>;
    delete body.correlationId;
    return body;
  }

  it('204 sets the secret; the address is matched case-insensitively by People', async () => {
    const g = await provisioned();
    const res = await redeem(g, { email: g.owner.email.toUpperCase() });
    expect(res.status).toBe(204);
    await expectConforms(res, 'post', PATH);
    const { rows } = await svc.owner.query('SELECT password_hash FROM credentials WHERE staff_id = $1', [g.owner.staffId]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
  });

  describe('401 invalid capability - one body for every case', () => {
    let expected: unknown;

    beforeAll(async () => {
      expected = await refusal(await redeem({ ...(await provisioned()), capability: 'unknown-capability' }));
      expect(expected).toMatchObject({ type: 'https://virtue.app/errors/invalid-capability', status: 401 });
    });

    it('used', async () => {
      const g = await provisioned();
      expect((await redeem(g)).status).toBe(204);
      expect(await refusal(await redeem(g))).toEqual(expected);
    });

    it('expired', async () => {
      const g = await provisioned();
      await svc.owner.query(
        "UPDATE secret_capabilities SET expires_at = now() - interval '1 second' WHERE tenant_id = $1",
        [g.tenant.tenantId],
      );
      expect(await refusal(await redeem(g))).toEqual(expected);
    });

    it('superseded by a newer one', async () => {
      const first = await provisioned();
      expect((await svc.provisionOwner(first)).status).toBe(200);
      expect(await refusal(await redeem(first))).toEqual(expected);
      expect((await redeem({ ...first, capability: await svc.latestCapability(first.tenant.tenantId) })).status).toBe(204);
    });

    it("another gym's capability, presented under this gym's short code", async () => {
      const mine = await provisioned();
      const theirs = await provisioned();
      expect(await refusal(await redeem({ ...mine, capability: theirs.capability }))).toEqual(expected);
    });

    it('an unknown short code', async () => {
      const g = await provisioned();
      expect(await refusal(await redeem(g, { tenantSlug: 'no-such-gym' }))).toEqual(expected);
    });

    it("an address that is not the capability's own person - and the capability survives", async () => {
      const g = await provisioned();
      const colleague = svc.stubs.addStaff(g.tenant.tenantId);
      expect(await refusal(await redeem(g, { email: colleague.email }))).toEqual(expected);
      expect(await refusal(await redeem(g, { email: 'nobody@example.test' }))).toEqual(expected);
      expect((await redeem(g)).status).toBe(204);
    });
  });

  it.each([
    ['too short', 'a'.repeat(11)],
    ['too long', 'a'.repeat(129)],
  ])('422 for a secret %s, naming the field and not the value', async (_case, secret) => {
    const g = await provisioned();
    const res = await redeem(g, { secret });
    expect(res.status).toBe(422);
    const body = (await expectConforms(res, 'post', PATH)) as { errors: unknown };
    expect(body.errors).toEqual([{ field: 'secret' }]);
    expect(JSON.stringify(body)).not.toContain(secret);
  });

  it('bounds are inclusive and counted in characters', async () => {
    expect((await redeem(await provisioned(), { secret: 'ñ'.repeat(12) })).status).toBe(204);
    expect((await redeem(await provisioned(), { secret: '🏋'.repeat(128) })).status).toBe(204);
  });

  it.each([
    ['Organization', 'organization', 'refuse'],
    ['Organization', 'organization', 'hang'],
    ['People', 'people', 'refuse'],
  ] as const)('503 when %s is unavailable (%s) - and the capability survives', async (_name, service, mode) => {
    const g = await provisioned();
    svc.stubs.mode[service] = mode;
    const res = await redeem(g);
    expect(res.status).toBe(503);
    await expectConforms(res, 'post', PATH);
    svc.stubs.mode[service] = 'answer';
    expect((await redeem(g)).status).toBe(204);
  });

  it('400 for a missing field', async () => {
    const res = await svc.api(PATH, { method: 'POST', body: { tenantSlug: 'x', capability: randomUUID() } });
    expect(res.status).toBe(400);
    await expectConforms(res, 'post', PATH);
  });
});
