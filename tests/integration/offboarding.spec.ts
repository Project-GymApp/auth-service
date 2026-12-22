import { randomUUID } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import { issueCapability } from '../../src/secrets/capabilities';
import { Consumer } from '../../src/messaging/consumers/consumer';
import { RunningService, type Gym } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * People's deactivation and Organization's suspension, consumed exactly as
 * they publish them - the shared envelope, as JSON text, to their
 * own exchanges.
 */
const DEACTIVATED_QUEUE = 'auth.people.staff-deactivated';

describe('offboarding', () => {
  let svc: RunningService;
  let conn: ChannelModel;
  let ch: Channel;

  beforeAll(async () => {
    svc = await RunningService.start();
    conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
    ch = await conn.createChannel();
    await ch.purgeQueue(`${DEACTIVATED_QUEUE}.dlq`);
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await svc.close();
  });

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  function envelope(eventType: string, tenantId: string | undefined, payload: Record<string, unknown>, eventId: string = randomUUID()) {
    return {
      eventId,
      eventType,
      eventVersion: 1,
      ...(tenantId ? { tenantId } : {}),
      occurredAt: new Date().toISOString(),
      actorType: 'SYSTEM',
      actorStaffId: null,
      payload,
    };
  }

  /** As Organization's and People's relays send it: the envelope as JSON text, routing key = eventType. */
  const publish = (exchange: string, body: { eventType: string }) =>
    ch.publish(exchange, body.eventType, Buffer.from(JSON.stringify(body)), { persistent: true });

  const deactivate = (tenantId: string | undefined, staffId: unknown, eventId?: string) => {
    const body = envelope('people.staff.deactivated', tenantId, { staffId }, eventId);
    publish('virtue.people', body);
    return body;
  };

  const count = async (sql: string, ...values: unknown[]) =>
    (await svc.owner.query(`SELECT count(*)::int AS n FROM ${sql}`, values)).rows[0].n as number;

  const credentialGone = (g: Gym) => waitFor(async () => (await count('credentials WHERE staff_id = $1', g.owner.staffId)) === 0, 10_000, 'credential destroyed');

  /** Lets in-flight handlers finish before asserting that nothing more happened. */
  const settle = async () => {
    await waitFor(async () => (await ch.checkQueue(DEACTIVATED_QUEUE)).messageCount === 0, 10_000, 'queue drained');
    await new Promise((r) => setTimeout(r, 500));
  };

  it('AS-1, AS-2: tokens revoked, credential and capabilities destroyed, renewal and sign-in refused', async () => {
    const g = await svc.activatedOwner();
    const t = g.tenant.tenantId;
    const session = await svc.session(g, g.secret);
    const recovery = await svc.w.db.run(t, async (em) => {
      const rows: { id: string }[] = await em.query('SELECT id FROM credentials');
      return issueCapability(em, t, rows[0].id, 'RECOVERY', 30 * 60_000);
    });

    deactivate(t, g.owner.staffId);
    await credentialGone(g);

    expect(await count('secret_capabilities WHERE tenant_id = $1', t)).toBe(0);
    const tokens = await svc.owner.query('SELECT revoked_reason FROM refresh_tokens WHERE staff_id = $1', [g.owner.staffId]);
    expect(tokens.rows.map((r) => r.revoked_reason)).toEqual(['STAFF_DEACTIVATED']);
    expect((await svc.refresh(session.refreshToken)).status).toBe(401);
    expect((await svc.signIn(g, g.secret)).status).toBe(401);

    // Edge case: a recovery link issued before the deactivation is dead.
    const redeem = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: g.tenant.slug, capability: recovery.capability.reveal(), email: g.owner.email, secret: 'a perfectly long secret' },
    });
    expect(redeem.status).toBe(401);

    // The access token already issued is not revocable; it runs out within its lifetime.
    const live = await svc.w.tokens.verify(session.accessToken);
    expect(live.exp * 1000 - Date.now()).toBeLessThanOrEqual(600_000);

    const revoked = await svc.notices(t, 'auth.session.revoked');
    const destroyed = await svc.notices(t, 'auth.credential.destroyed');
    expect(revoked).toEqual([expect.objectContaining({ actorType: 'SYSTEM', payload: { staffId: g.owner.staffId, reason: 'STAFF_DEACTIVATED' } })]);
    expect(destroyed).toEqual([expect.objectContaining({ actorType: 'SYSTEM', payload: { staffId: g.owner.staffId } })]);
  });

  it('013: a person who is also a client keeps their credential as a client; only the staff side ends', async () => {
    const g = await svc.activatedOwner();
    const t = g.tenant.tenantId;
    g.owner.clientId = randomUUID();
    g.owner.clientStatus = 'ACTIVE';
    await svc.owner.query('UPDATE credentials SET client_id = $1, client_access_given_at = now() WHERE staff_id = $2', [g.owner.clientId, g.owner.staffId]);
    const staffSession = await svc.api('/api/v1/auth/sign-in', {
      method: 'POST',
      body: { tenantSlug: g.tenant.slug, email: g.owner.email, password: g.secret, profile: 'STAFF' },
    });
    const { refreshToken } = (await staffSession.json()) as { refreshToken: string };

    deactivate(t, g.owner.staffId);
    await waitFor(async () => (await count('credentials WHERE tenant_id = $1 AND staff_id IS NULL', t)) === 1, 10_000, 'staff profile cleared');
    expect(await count('credentials WHERE tenant_id = $1 AND client_id = $2', t, g.owner.clientId)).toBe(1);
    expect((await svc.refresh(refreshToken)).status).toBe(401);

    g.owner.staffStatus = 'INACTIVE';
    const asClient = await svc.signIn(g, g.secret);
    expect(asClient.status).toBe(200);
    const { accessToken } = (await asClient.json()) as { accessToken: string };
    await expect(svc.w.tokens.verifyClient(accessToken)).resolves.toMatchObject({ clientId: g.owner.clientId });
  });

  it('AS-5, SC-029: redelivery changes nothing and writes no second notice', async () => {
    const g = await svc.activatedOwner();
    await svc.session(g, g.secret);
    const first = deactivate(g.tenant.tenantId, g.owner.staffId);
    await credentialGone(g);

    deactivate(g.tenant.tenantId, g.owner.staffId, first.eventId); // the same message again
    deactivate(g.tenant.tenantId, g.owner.staffId); // or a second notice of the same fact
    await settle();

    expect(await svc.notices(g.tenant.tenantId, 'auth.session.revoked')).toHaveLength(1);
    expect(await svc.notices(g.tenant.tenantId, 'auth.credential.destroyed')).toHaveLength(1);
    expect((await ch.checkQueue(`${DEACTIVATED_QUEUE}.dlq`)).messageCount).toBe(0);
  });

  it('an employee who never held a credential is acknowledged as nothing to do', async () => {
    const g = svc.gym();
    deactivate(g.tenant.tenantId, g.owner.staffId);
    await settle();
    expect(await svc.notices(g.tenant.tenantId)).toEqual([]);
    expect((await ch.checkQueue(`${DEACTIVATED_QUEUE}.dlq`)).messageCount).toBe(0);
  });

  it('FR-080: a message with no tenant, or a malformed payload, is dead-lettered - never defaulted', async () => {
    await ch.purgeQueue(`${DEACTIVATED_QUEUE}.dlq`);
    const g = await svc.activatedOwner();
    deactivate(undefined, g.owner.staffId);
    deactivate('not-a-tenant', g.owner.staffId);
    deactivate(g.tenant.tenantId, 'not-a-staff-id');
    ch.publish('virtue.people', 'people.staff.deactivated', Buffer.from('not json at all'));

    await waitFor(async () => (await ch.checkQueue(`${DEACTIVATED_QUEUE}.dlq`)).messageCount === 4, 10_000, 'four dead letters');
    expect(await count('credentials WHERE staff_id = $1', g.owner.staffId)).toBe(1);
    await ch.purgeQueue(`${DEACTIVATED_QUEUE}.dlq`);
  });

  it('AS-6: a notice published while this service is disconnected is applied when it reconnects', async () => {
    const g = await svc.activatedOwner();
    await svc.w.broker.stop();
    deactivate(g.tenant.tenantId, g.owner.staffId);
    await new Promise((r) => setTimeout(r, 500));
    expect(await count('credentials WHERE staff_id = $1', g.owner.staffId)).toBe(1);

    await svc.w.broker.start();
    await credentialGone(g);
  });

  it('AS-3, AS-4: suspension revokes every token in the gym and refuses issuance; reactivation permits sign-in', async () => {
    const g = await svc.activatedOwner();
    const t = g.tenant.tenantId;
    const a = await svc.session(g, g.secret);
    const b = await svc.session(g, g.secret);
    const other = await svc.activatedOwner();
    const untouched = await svc.session(other, other.secret);

    g.tenant.status = 'SUSPENDED';
    publish('virtue.organization', envelope('organization.tenant.suspended', t, { tenantId: t }));
    await waitFor(async () => (await count("refresh_tokens WHERE tenant_id = $1 AND revoked_reason = 'TENANT_SUSPENDED'", t)) === 2, 10_000, 'tokens revoked');

    expect((await svc.refresh(a.refreshToken)).status).toBe(401);
    expect((await svc.refresh(b.refreshToken)).status).toBe(401);
    expect((await svc.signIn(g, g.secret)).status).toBe(401);
    expect(await svc.notices(t, 'auth.session.revoked')).toEqual([
      expect.objectContaining({ payload: { staffId: null, reason: 'TENANT_SUSPENDED' } }),
    ]);
    // Another gym is not touched.
    expect((await svc.refresh(untouched.refreshToken)).status).toBe(200);

    g.tenant.status = 'ACTIVE';
    publish('virtue.organization', envelope('organization.tenant.reactivated', t, { tenantId: t }));
    await waitFor(async () => (await ch.checkQueue('auth.organization.tenant-reactivated')).messageCount === 0, 10_000, 'reactivation consumed');
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
  });

  it('a suspension read after the gym opened again ends the sessions from before it, and no later one', async () => {
    const g = await svc.activatedOwner();
    const t = g.tenant.tenantId;
    const before = await svc.session(g, g.secret);
    await new Promise((r) => setTimeout(r, 1_000));
    const late = envelope('organization.tenant.suspended', t, { tenantId: t });
    await new Promise((r) => setTimeout(r, 1_000));
    const after = await svc.session(g, g.secret);

    publish('virtue.organization', late);
    await waitFor(async () => (await count("refresh_tokens WHERE tenant_id = $1 AND revoked_reason = 'TENANT_SUSPENDED'", t)) === 1, 10_000, 'the first session ended');
    expect((await svc.refresh(before.refreshToken)).status).toBe(401);
    expect((await svc.refresh(after.refreshToken)).status).toBe(200);
  });

  it('a handler that keeps failing is retried, then dead-lettered rather than dropped; one that recovers is acked', async () => {
    const body = Buffer.from(JSON.stringify(envelope('people.staff.deactivated', randomUUID(), { staffId: randomUUID() })));
    let calls = 0;
    const failing = new Consumer(svc.w.broker, svc.w.db, 'unused', (p) => p, async () => {
      calls++;
      throw new Error('database unavailable');
    }, { attempts: 3, retryDelayMs: 10 });
    await expect(failing.handle(body)).resolves.toBe('dead-letter');
    expect(calls).toBe(3);

    calls = 0;
    const flaky = new Consumer(svc.w.broker, svc.w.db, 'unused', (p) => p, async () => {
      if (++calls === 1) throw new Error('transient');
    }, { attempts: 3, retryDelayMs: 10 });
    await expect(flaky.handle(body)).resolves.toBe('ack');
    expect(calls).toBe(2);
  });
});
