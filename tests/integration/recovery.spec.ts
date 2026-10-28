import { RunningService, type Gym } from '../support/service';

/**
 * User Story 9 (FR-013-FR-020, SC-009, SC-010, SC-034, SC-035, research
 * R-008, R-015): recovery issues a link only to someone it should, the link
 * works once, and changing a secret needs no link at all.
 */
describe('recovery and change', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  const recoveries = async (g: Gym) =>
    (await svc.pendingDeliveries(g.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_RECOVERY');
  const redeem = (g: Gym, capability: string, secret: string) =>
    svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: g.tenant.slug, capability, email: g.owner.email, secret },
    });

  it('AS-1: a recovery link is queued to the address, naming the gym, expiring in 30 minutes', async () => {
    const g = await svc.activatedOwner();
    expect((await svc.recover(g)).status).toBe(202);
    const [request] = await recoveries(g);
    expect(request).toMatchObject({ to: g.owner.email, variables: { gymName: g.tenant.name, gymSlug: g.tenant.slug } });
    const minutes = (Date.parse(request.capabilityExpiresAt!) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29.9);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('AS-2, AS-3, SC-010: the new secret works, the old does not, and no earlier session survives', async () => {
    const g = await svc.activatedOwner();
    const before = await svc.session(g, g.secret);
    await svc.recover(g);
    const capability = (await recoveries(g))[0].capability!;

    expect((await redeem(g, capability, 'the recovered new secret')).status).toBe(204);
    expect((await svc.signIn(g, 'the recovered new secret')).status).toBe(200);
    expect((await svc.signIn(g, g.secret)).status).toBe(401);
    expect((await svc.refresh(before.refreshToken)).status).toBe(401);

    // FR-018a: recovery sends a password-changed notice.
    const changed = (await svc.pendingDeliveries(g.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_CHANGED');
    expect(changed).toHaveLength(1);
  });

  it('AS-4, SC-009: a used, an expired and a superseded link are refused', async () => {
    const g = await svc.activatedOwner();
    await svc.recover(g);
    await svc.recover(g);
    const [first, second] = (await recoveries(g)).map((d) => d.capability!);
    expect((await redeem(g, first, 'superseded link secret')).status).toBe(401);
    expect((await redeem(g, second, 'the newest link secret')).status).toBe(204);
    expect((await redeem(g, second, 'used link again secret')).status).toBe(401);

    await svc.recover(g);
    const third = (await recoveries(g)).pop()!.capability!;
    await svc.owner.query("UPDATE secret_capabilities SET expires_at = now() - interval '1 second' WHERE tenant_id = $1", [g.tenant.tenantId]);
    expect((await redeem(g, third, 'an expired link secret')).status).toBe(401);
  });

  it('SC-032, R-008: the fourth request in an hour issues nothing, and answers the same', async () => {
    const g = await svc.activatedOwner();
    for (let i = 0; i < 3; i++) expect((await svc.recover(g)).status).toBe(202);
    const fourth = await svc.recover(g);
    expect(fourth.status).toBe(202);
    expect(await fourth.text()).toBe('');
    expect(await recoveries(g)).toHaveLength(3);
    const issued = await svc.owner.query("SELECT count(*)::int AS n FROM secret_capabilities WHERE tenant_id = $1 AND occasion = 'RECOVERY'", [
      g.tenant.tenantId,
    ]);
    expect(issued.rows[0].n).toBe(3);
    expect(await svc.w.metrics.scrape()).toMatch(new RegExp(`auth_rate_limited_total\\{tenant="${g.tenant.tenantId}",limit="per_credential"\\} 1`));
  });

  it('issues nothing for an unknown address, a client, an inactive employee or a former one', async () => {
    const g = await svc.activatedOwner();
    const client = svc.stubs.addStaff(g.tenant.tenantId, { staffId: null, staffStatus: null });
    const inactive = await svc.employee(g);
    inactive.owner.staffStatus = 'INACTIVE';
    const former = await svc.employee(g);
    await svc.owner.query('DELETE FROM credentials WHERE staff_id = $1', [former.owner.staffId]);

    for (const email of ['nobody@example.test', client.email, inactive.owner.email, former.owner.email]) {
      expect((await svc.recover(g, email)).status).toBe(202);
    }
    expect(await recoveries(g)).toEqual([]);
  });

  it('AS-5, SC-034: change needs no link, signs out everywhere else, keeps this device signed in, and notifies once', async () => {
    const g = await svc.activatedOwner();
    const elsewhere = await svc.session(g, g.secret);
    const here = await svc.session(g, g.secret);

    const res = await svc.changeSecret(here.accessToken, { currentSecret: g.secret, newSecret: 'changed without a link', email: g.owner.email });
    expect(res.status).toBe(200);
    const fresh = (await res.json()) as { refreshToken: string };

    expect((await svc.refresh(elsewhere.refreshToken)).status).toBe(401);
    expect((await svc.refresh(here.refreshToken)).status).toBe(401);
    expect((await svc.refresh(fresh.refreshToken)).status).toBe(200); // still signed in here
    expect((await svc.signIn(g, 'changed without a link')).status).toBe(200);
    expect((await svc.signIn(g, g.secret)).status).toBe(401);

    const t = g.tenant.tenantId;
    expect(await recoveries(g)).toEqual([]);
    const changed = (await svc.pendingDeliveries(t)).filter((d) => d.type === 'PASSWORD_CHANGED');
    expect(changed).toHaveLength(1);
    expect(changed[0].to).toBe(g.owner.email);
    expect((await svc.notices(t, 'auth.secret.changed')).map((n) => n.payload.occasion)).toEqual(['ACTIVATION', 'CHANGE']);
    expect(await svc.notices(t, 'auth.session.revoked')).toEqual([
      expect.objectContaining({ payload: { staffId: g.owner.staffId, reason: 'SECRET_SET' } }),
    ]);
  });

  it('SC-035: a password-changed notice carries no capability, no link and no secret', async () => {
    const g = await svc.activatedOwner();
    const { accessToken } = await svc.session(g, g.secret);
    await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: 'yet another new secret', email: g.owner.email });
    const [changed] = (await svc.pendingDeliveries(g.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_CHANGED');
    expect(changed).not.toHaveProperty('capability');
    expect(changed).not.toHaveProperty('capabilityExpiresAt');
    expect(Object.keys(changed.variables).sort()).toEqual(['changedAt', 'gymName']);
    expect(JSON.stringify(changed)).not.toMatch(/https?:|yet another new secret/);
  });

  it('a wrong current secret counts toward the lockout like a sign-in', async () => {
    const g = await svc.activatedOwner();
    const { accessToken } = await svc.session(g, g.secret);
    for (let i = 0; i < 5; i++) {
      expect((await svc.changeSecret(accessToken, { currentSecret: `guess ${i}`, newSecret: 'never accepted secret', email: g.owner.email })).status).toBe(401);
    }
    expect((await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: 'never accepted secret', email: g.owner.email })).status).toBe(401);
    expect((await svc.signIn(g, g.secret)).status).toBe(401);
  });

  it('the per-origin limit stops issuing past its rate, with the same answer', async () => {
    await svc.restart({ RECOVERY_PER_ORIGIN_PER_HOUR: '2' });
    const a = await svc.activatedOwner();
    const b = await svc.activatedOwner();
    const c = await svc.activatedOwner();
    for (const g of [a, b, c]) expect((await svc.recover(g)).status).toBe(202);
    expect((await recoveries(a)).length + (await recoveries(b)).length).toBe(2);
    expect(await recoveries(c)).toEqual([]);
    expect(await svc.w.metrics.scrape()).toMatch(/limit="per_origin"\} 1/);
  });
});
