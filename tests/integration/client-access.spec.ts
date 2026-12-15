import { randomUUID } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import { RunningService, type Gym } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * 013 US1: a client given portal access by staff or on enrollment chooses a
 * password through the emailed link and signs in to the client area.
 */
describe('client access (013 US1)', () => {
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
  const give = (clientId: string, token = staffToken) => svc.authed(token, path(clientId), { method: 'POST' });
  const stateOf = async (clientId: string) => ((await (await svc.authed(staffToken, path(clientId))).json()) as { state: string }).state;
  const deliveriesTo = async (email: string) => (await svc.pendingDeliveries(owner.tenant.tenantId)).filter((d) => d.to === email);
  const redeem = (capability: string, email: string, secret: string) =>
    svc.api('/api/v1/auth/secret', { method: 'POST', body: { tenantSlug: owner.tenant.slug, capability, email, secret } });

  const enrolled = (clientId: string) =>
    ch.publish(
      'virtue.billing',
      'billing.enrollment.completed',
      Buffer.from(
        JSON.stringify({
          eventId: randomUUID(),
          eventType: 'billing.enrollment.completed',
          eventVersion: 1,
          tenantId: owner.tenant.tenantId,
          occurredAt: new Date().toISOString(),
          actorType: 'STAFF',
          actorStaffId: owner.owner.staffId,
          payload: { enrollmentId: randomUUID(), clientId, branchId: randomUUID(), membershipId: randomUUID() },
        }),
      ),
      { persistent: true },
    );

  it('staff give access: an activation link, then the client chooses a password and signs in as a client', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    expect(await stateOf(client.clientId!)).toBe('NONE');

    const res = await give(client.clientId!);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({});
    expect(await stateOf(client.clientId!)).toBe('PENDING');

    const [delivery] = await deliveriesTo(client.email);
    expect(delivery).toMatchObject({ type: 'CLIENT_ACTIVATION', variables: { gymSlug: owner.tenant.slug, clientDisplayName: client.displayName } });
    expect((await svc.notices(owner.tenant.tenantId, 'auth.clientAccess.given')).map((n) => n.payload)).toContainEqual({ clientId: client.clientId });

    expect((await redeem(delivery.capability!, client.email, 'a client chose this secret')).status).toBe(204);
    const signedIn = await svc.signIn({ tenant: owner.tenant, owner: client }, 'a client chose this secret');
    expect(signedIn.status).toBe(200);
    const { accessToken } = (await signedIn.json()) as { accessToken: string };
    await expect(svc.w.tokens.verifyClient(accessToken)).resolves.toMatchObject({ clientId: client.clientId });
    expect(await stateOf(client.clientId!)).toBe('ACTIVE');
    expect((await give(client.clientId!)).status).toBe(409);
  });

  it('sending again supersedes the earlier link', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    await give(client.clientId!);
    await give(client.clientId!);
    const [first, second] = await deliveriesTo(client.email);
    expect((await redeem(first.capability!, client.email, 'the first link is dead now')).status).toBe(401);
    expect((await redeem(second.capability!, client.email, 'the second link still works')).status).toBe(204);
  });

  it('refusals: no address 422, inactive or another gym\'s client 404, no client_access.write 403', async () => {
    const noEmail = svc.stubs.addClient(owner.tenant.tenantId, { email: '' });
    const res = await give(noEmail.clientId!);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ type: 'https://virtue.app/errors/client-has-no-email' });

    expect((await give(svc.stubs.addClient(owner.tenant.tenantId, { clientStatus: 'INACTIVE' }).clientId!)).status).toBe(404);
    expect((await give(svc.stubs.addClient(randomUUID()).clientId!)).status).toBe(404);
    expect((await give(randomUUID())).status).toBe(404);

    const readOnly = await svc.token(owner, ['clients.read']);
    expect((await give(svc.stubs.addClient(owner.tenant.tenantId).clientId!, readOnly)).status).toBe(403);
  });

  it('FR-006: an employee who already has a password gains the client profile and is told, with no link', async () => {
    const employee = await svc.employee(owner);
    employee.owner.clientId = randomUUID();
    employee.owner.clientStatus = 'ACTIVE';

    expect((await give(employee.owner.clientId)).status).toBe(202);
    const sent = await deliveriesTo(employee.owner.email);
    expect(sent.map((d) => d.type)).toEqual(['CLIENT_PROFILE_ADDED']);
    expect(sent[0].capability).toBeUndefined();
    expect(await stateOf(employee.owner.clientId)).toBe('ACTIVE');
    expect((await svc.signIn(employee, employee.secret)).status).toBe(409);
  });

  it('R-908: enrollment gives access once, even redelivered; a client without an address gets nothing', async () => {
    const client = svc.stubs.addClient(owner.tenant.tenantId);
    const noEmail = svc.stubs.addClient(owner.tenant.tenantId, { email: '' });
    enrolled(client.clientId!);
    enrolled(noEmail.clientId!);
    enrolled(client.clientId!);

    await waitFor(async () => (await stateOf(client.clientId!)) === 'PENDING', 10_000, 'access given');
    await waitFor(async () => (await ch.checkQueue('auth.billing.enrollment-completed')).messageCount === 0, 10_000, 'queue drained');
    await new Promise((r) => setTimeout(r, 500));

    expect((await deliveriesTo(client.email)).map((d) => d.type)).toEqual(['CLIENT_ACTIVATION']);
    const given = await svc.notices(owner.tenant.tenantId, 'auth.clientAccess.given');
    const forClient = given.filter((n) => n.payload.clientId === client.clientId);
    expect(forClient).toHaveLength(1);
    expect(forClient[0].actorType).toBe('SYSTEM');
    expect(await stateOf(noEmail.clientId!)).toBe('NONE');
  });
});
