import { randomUUID } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import { Secret } from '../../src/common/sensitive/secret';
import { RunningService, type Gym } from '../support/service';
import type { StubPerson } from '../support/stubs';
import { waitFor } from '../support/wait';

/**
 * 013 US5: staff withdraw a client's portal access, or People deactivates the
 * client, and it ends: renewal refused at once, the credential gone (or only
 * its client profile, for a person who is staff too), and giving access again
 * means a new link and a new password.
 */
describe('client access withdrawn (013 US5)', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };
  let staffToken: string;
  let conn: ChannelModel;
  let ch: Channel;

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
    staffToken = await svc.token(owner, ['clients.read', 'client_access.write']);
    conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
    ch = await conn.createChannel();
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await svc.close();
  });

  const path = (clientId: string) => `/api/v1/clients/${clientId}/portal-access`;
  const withdraw = (clientId: string, token = staffToken) => svc.authed(token, path(clientId), { method: 'DELETE' });
  const stateOf = async (clientId: string) => ((await (await svc.authed(staffToken, path(clientId))).json()) as { state: string }).state;
  const asGym = (person: StubPerson) => ({ tenant: owner.tenant, owner: person }) as Gym;
  const withdrawn = async (clientId: string) =>
    (await svc.notices(owner.tenant.tenantId, 'auth.clientAccess.withdrawn')).filter((n) => n.payload.clientId === clientId);

  async function withAccess(person: StubPerson) {
    const secret = `client secret ${randomUUID()}`;
    await svc.owner.query(
      `INSERT INTO credentials (tenant_id, user_id, staff_id, client_id, client_access_given_at, password_hash)
       VALUES ($1, $2, $3, $4, now(), $5)`,
      [owner.tenant.tenantId, person.userId, person.staffId, person.clientId, await svc.w.password.hash(new Secret(secret))],
    );
    return secret;
  }

  const deactivated = (clientId: string, eventId = randomUUID()) =>
    ch.publish(
      'virtue.people',
      'people.client.deactivated',
      Buffer.from(
        JSON.stringify({
          eventId,
          eventType: 'people.client.deactivated',
          eventVersion: 1,
          tenantId: owner.tenant.tenantId,
          occurredAt: new Date().toISOString(),
          actorType: 'STAFF',
          actorStaffId: owner.owner.staffId,
          payload: { clientId },
        }),
      ),
      { persistent: true },
    );

  it('FR-003: staff withdraw access; renewal and sign-in end at once; repeating it is 204 and nothing', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    const secret = await withAccess(client);
    const session = await svc.session(asGym(client), secret);

    expect((await withdraw(client.clientId!)).status).toBe(204);
    expect((await svc.refresh(session.refreshToken)).status).toBe(401);
    expect((await svc.signIn(asGym(client), secret)).status).toBe(401);
    expect(await stateOf(client.clientId!)).toBe('NONE');
    const [notice] = await withdrawn(client.clientId!);
    expect(notice).toMatchObject({ actorType: 'STAFF', payload: { clientId: client.clientId, reason: 'ACCESS_WITHDRAWN' } });

    expect((await withdraw(client.clientId!)).status).toBe(204);
    expect(await withdrawn(client.clientId!)).toHaveLength(1);
  });

  it('US5-3: giving access again sends a new link, and the old password no longer works', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    const secret = await withAccess(client);
    await withdraw(client.clientId!);

    expect((await svc.authed(staffToken, path(client.clientId!), { method: 'POST' })).status).toBe(202);
    expect(await stateOf(client.clientId!)).toBe('PENDING');
    expect((await svc.signIn(asGym(client), secret)).status).toBe(401);
    const links = (await svc.pendingDeliveries(owner.tenant.tenantId)).filter((d) => d.to === client.email && d.type === 'CLIENT_ACTIVATION');
    expect(links).toHaveLength(1);
  });

  it('a person who is staff too keeps their staff side; only the client profile goes', async () => {
    const person = svc.stubs.addStaff(owner.tenant.tenantId, { clientId: randomUUID(), clientStatus: 'ACTIVE' });
    const secret = await withAccess(person);
    const gym = asGym(person);
    expect((await svc.signIn(gym, secret)).status).toBe(409);
    const as = async (profile: string) =>
      (await (await svc.api('/api/v1/auth/sign-in', { method: 'POST', body: { tenantSlug: gym.tenant.slug, email: person.email, password: secret, profile } })).json()) as {
        refreshToken: string;
      };
    const asClient = await as('CLIENT');
    const asStaff = await as('STAFF');

    expect((await withdraw(person.clientId!)).status).toBe(204);
    expect((await svc.refresh(asClient.refreshToken)).status).toBe(401);
    expect((await svc.refresh(asStaff.refreshToken)).status).toBe(200);
    expect((await svc.signIn(gym, secret)).status).toBe(200); // no choice left: staff
  });

  it('FR-004: a deactivated client loses access with no actor, once, even redelivered', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    const secret = await withAccess(client);
    const session = await svc.session(asGym(client), secret);
    const eventId = randomUUID();
    deactivated(client.clientId!, eventId);
    deactivated(client.clientId!, eventId);
    deactivated(client.clientId!);

    await waitFor(async () => (await stateOf(client.clientId!)) === 'NONE', 10_000, 'access withdrawn');
    await waitFor(async () => (await ch.checkQueue('auth.people.client-deactivated')).messageCount === 0, 10_000, 'queue drained');
    await new Promise((r) => setTimeout(r, 500));

    expect((await svc.refresh(session.refreshToken)).status).toBe(401);
    const notices = await withdrawn(client.clientId!);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ actorType: 'SYSTEM', payload: { reason: 'CLIENT_DEACTIVATED' } });
  });

  it('withdrawing needs client_access.write', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    await withAccess(client);
    const reader = await svc.token(owner, ['clients.read']);
    expect((await withdraw(client.clientId!, reader)).status).toBe(403);
    expect(await stateOf(client.clientId!)).toBe('ACTIVE');
  });
});
