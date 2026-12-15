import { randomUUID } from 'node:crypto';
import { Secret } from '../../src/common/sensitive/secret';
import { RunningService, type Gym } from '../support/service';
import type { StubPerson } from '../support/stubs';

/**
 * 013 US4: a client with portal access recovers a forgotten password exactly
 * as staff do (004 FR-014): same request, same 202 whoever asks, a link only
 * to someone whose profile is active and who holds a credential.
 */
describe('client recovery (013 US4)', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  const asGym = (person: StubPerson) => ({ tenant: owner.tenant, owner: person }) as Gym;
  const links = async (to: string) =>
    (await svc.pendingDeliveries(owner.tenant.tenantId)).filter((d) => d.type === 'PASSWORD_RECOVERY' && d.to === to);

  async function withCredential(person: StubPerson, secret: string) {
    await svc.owner.query(
      `INSERT INTO credentials (tenant_id, user_id, staff_id, client_id, client_access_given_at, password_hash)
       VALUES ($1, $2, $3, $4, now(), $5)`,
      [owner.tenant.tenantId, person.userId, person.staffId, person.clientId, await svc.w.password.hash(new Secret(secret))],
    );
  }

  it('a client gets a link, chooses a new password, and every earlier session ends', async () => {
    const person = svc.stubs.addClient(owner.tenant.tenantId);
    const old = `old client secret ${randomUUID()}`;
    await withCredential(person, old);
    const gym = asGym(person);
    const before = await svc.session(gym, old);

    expect((await svc.recover(gym)).status).toBe(202);
    const [link] = await links(person.email);
    expect(link).toMatchObject({ variables: { gymName: owner.tenant.name, gymSlug: owner.tenant.slug } });

    const redeemed = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: owner.tenant.slug, capability: link.capability, email: person.email, secret: 'the client recovered secret' },
    });
    expect(redeemed.status).toBe(204);
    expect((await svc.signIn(gym, 'the client recovered secret')).status).toBe(200);
    expect((await svc.signIn(gym, old)).status).toBe(401);
    expect((await svc.refresh(before.refreshToken)).status).toBe(401);
    expect((await svc.pendingDeliveries(owner.tenant.tenantId)).some((d) => d.type === 'PASSWORD_CHANGED' && d.to === person.email)).toBe(true);
  });

  it('no link, and the same 202, for a client never given access or no longer active', async () => {
    const neverGiven = svc.stubs.addClient(owner.tenant.tenantId);
    const inactive = svc.stubs.addClient(owner.tenant.tenantId, { clientStatus: 'INACTIVE' });
    await withCredential(inactive, `inactive secret ${randomUUID()}`);

    for (const person of [neverGiven, inactive]) {
      expect((await svc.recover(asGym(person))).status).toBe(202);
      expect(await links(person.email)).toHaveLength(0);
    }
  });

  it('T040: a client changes their own password with a client session and stays signed in', async () => {
    const person = svc.stubs.addClient(owner.tenant.tenantId);
    const old = `client change old ${randomUUID()}`;
    await withCredential(person, old);
    const gym = asGym(person);
    const elsewhere = await svc.session(gym, old);
    const here = await svc.session(gym, old);
    const change = (token: string, email: string, currentSecret = old) =>
      svc.authed(token, '/api/v1/auth/secret/change', { method: 'POST', body: { currentSecret, newSecret: 'the client changed secret', email } });

    expect((await change(here.accessToken, owner.owner.email)).status).toBe(401); // another person's address
    expect((await change(here.accessToken, person.email, 'not the current one')).status).toBe(401);

    const changed = await change(here.accessToken, person.email);
    expect(changed.status).toBe(200);
    const pair = (await changed.json()) as { accessToken: string; refreshToken: string };
    await expect(svc.w.tokens.verifyClient(pair.accessToken)).resolves.toMatchObject({ clientId: person.clientId });
    expect((await svc.refresh(pair.refreshToken)).status).toBe(200);
    expect((await svc.refresh(elsewhere.refreshToken)).status).toBe(401);
    expect((await svc.signIn(gym, 'the client changed secret')).status).toBe(200);
    expect((await svc.pendingDeliveries(owner.tenant.tenantId)).some((d) => d.type === 'PASSWORD_CHANGED' && d.to === person.email)).toBe(true);
  });

  it('a person no longer staff but still a client recovers through the client profile', async () => {
    const person = svc.stubs.addStaff(owner.tenant.tenantId, { clientId: randomUUID(), clientStatus: 'ACTIVE', staffStatus: 'INACTIVE' });
    await withCredential(person, `both secret ${randomUUID()}`);
    expect((await svc.recover(asGym(person))).status).toBe(202);
    expect(await links(person.email)).toHaveLength(1);
  });
});
