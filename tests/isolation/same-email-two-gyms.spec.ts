import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';

/**
 * One person, one address, employed at two gyms (US5 AS-4, AS-5, AS-6;
 * FR-003 is per tenant). Two credentials, two secrets; each sign-in is bound
 * to the gym it named and verifies only against that gym's record.
 */
describe('isolation: the same address at two gyms', () => {
  let svc: RunningService;
  const email = `shared-${randomUUID().slice(0, 8)}@example.test`;
  let north: Gym & { secret: string };
  let south: Gym & { secret: string };

  /** A gym whose owner is employed under the shared address, activated with its own secret. */
  async function gymFor(secret: string): Promise<Gym & { secret: string }> {
    const tenant = svc.stubs.addTenant({ provisioningState: 'OWNER_PENDING' });
    const owner = svc.stubs.addStaff(tenant.tenantId, { email });
    const gym = { tenant, owner };
    expect((await svc.provisionOwner(gym)).status).toBe(200);
    const capability = await svc.latestCapability(tenant.tenantId);
    const res = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: tenant.slug, capability, email, secret },
    });
    expect(res.status).toBe(204);
    tenant.provisioningState = 'COMPLETE';
    return { ...gym, secret };
  }

  beforeAll(async () => {
    svc = await RunningService.start();
    north = await gymFor('north secret is long enough');
    south = await gymFor('south secret is long enough');
  });

  afterAll(() => svc.close());

  it('AS-4, AS-6: each sign-in yields a session naming its own gym, and only that gym', async () => {
    for (const g of [north, south]) {
      const { accessToken } = await svc.session(g, g.secret);
      const session = await svc.w.tokens.verify(accessToken);
      expect(session).toMatchObject({ tenantId: g.tenant.tenantId, userId: g.owner.userId, staffId: g.owner.staffId });
    }
    expect(north.owner.userId).not.toBe(south.owner.userId);
  });

  it("AS-4: neither credential verifies against the other gym's record", async () => {
    expect((await svc.signIn(north, south.secret)).status).toBe(401);
    expect((await svc.signIn(south, north.secret)).status).toBe(401);
  });

  it("a lockout at one gym leaves the other gym's credential alone", async () => {
    for (let i = 0; i < 5; i++) await svc.signIn(north, `wrong secret number ${i}`);
    expect((await svc.signIn(north, north.secret)).status).toBe(401);
    expect((await svc.signIn(south, south.secret)).status).toBe(200);
    const { rows } = await svc.owner.query('SELECT failed_attempts, locked_until FROM credentials WHERE tenant_id = $1', [
      south.tenant.tenantId,
    ]);
    expect(rows[0]).toEqual({ failed_attempts: 0, locked_until: null });
  });

  it("AS-5: recovery naming one gym affects only that gym's credential", async () => {
    const southBefore = (await svc.owner.query('SELECT * FROM secret_capabilities WHERE tenant_id = $1 ORDER BY id', [south.tenant.tenantId])).rows;
    await svc.recover(north);
    const sent = (await svc.pendingDeliveries(north.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_RECOVERY');
    expect(sent).toHaveLength(1);
    // Only north is named in it; south is never mentioned or altered.
    expect(sent[0].variables).toEqual({ gymName: north.tenant.name, gymSlug: north.tenant.slug });
    expect((await svc.pendingDeliveries(south.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_RECOVERY')).toEqual([]);
    expect((await svc.owner.query('SELECT * FROM secret_capabilities WHERE tenant_id = $1 ORDER BY id', [south.tenant.tenantId])).rows).toEqual(southBefore);
    // And the link it carries sets north's secret alone.
    const res = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: north.tenant.slug, capability: sent[0].capability, email, secret: 'north recovered secret' },
    });
    expect(res.status).toBe(204);
    expect((await svc.signIn(north, 'north recovered secret')).status).toBe(200);
    expect((await svc.signIn(south, south.secret)).status).toBe(200);
  });
});
