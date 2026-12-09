import { randomBytes, randomUUID } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import type { Client } from 'pg';
import type { TenantTransaction } from '../../src/database/tenant-transaction.service';
import { OutboxCipher } from '../../src/crypto/outbox-cipher.service';
import { Metrics } from '../../src/observability/metrics';
import { Broker } from '../../src/messaging/broker.service';
import { DeliveryOutboxService } from '../../src/messaging/delivery-outbox.service';
import { OutboxService } from '../../src/messaging/outbox.service';
import { Relay } from '../../src/messaging/relay.service';
import { Capability } from '../../src/common/sensitive/capability';
import { EmailAddress } from '../../src/common/sensitive/email-address';
import { appTransactions, ownerUrl, rawClient } from '../support/db';
import { waitFor } from '../support/wait';

const outbox = new OutboxService();

/**
 * The relay against a real PostgreSQL and RabbitMQ.
 * Expiration, confirms and redelivery are broker behaviour; a fake would only
 * test the fake.
 */
describe('relay', () => {
  const amqpUrl = process.env.TEST_AMQP_URL!;
  const cipher = new OutboxCipher(randomBytes(32).toString('base64'));
  let metrics: Metrics;
  let broker: Broker;
  let relay: Relay;
  let deliveries: DeliveryOutboxService;
  let owner: Client;
  let db: TenantTransaction;
  let close: () => Promise<void>;
  let conn: ChannelModel;
  let ch: Channel;
  let received: ConsumeMessage[];

  beforeAll(async () => {
    ({ db, close } = await appTransactions());
    owner = await rawClient(ownerUrl());
    broker = new Broker(amqpUrl);
    await broker.start();
    await waitFor(() => broker.isConnected, 10_000, 'broker');

    conn = await amqplib.connect(amqpUrl);
    ch = await conn.createChannel();
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, 'auth', '#');
    await ch.bindQueue(q.queue, 'notification', 'message.send');
    await ch.consume(q.queue, (m) => m && received.push(m), { noAck: true });
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await broker.stop();
    await owner.end();
    await close();
  });

  beforeEach(async () => {
    received = [];
    metrics = new Metrics();
    relay = new Relay(db, broker, cipher, metrics);
    deliveries = new DeliveryOutboxService(cipher, 24, metrics);
    await owner.query('DELETE FROM outbox');
    await owner.query('DELETE FROM delivery_outbox');
  });

  const body = (m: ConsumeMessage) => JSON.parse(m.content.toString());

  it('publishes notices in occurrence order and marks them', async () => {
    const tenant = randomUUID();
    const ids: string[] = [];
    for (const staffId of [randomUUID(), randomUUID(), randomUUID()]) {
      ids.push(
        await db.run(tenant, (em) =>
          outbox.notice(em, { tenantId: tenant, eventType: 'auth.credential.created', actorStaffId: null, payload: { staffId } }),
        ),
      );
    }
    await relay.drain();
    await waitFor(() => received.length === 3, 10_000, 'three notices');

    expect(received.map((m) => body(m).eventId)).toEqual(ids);
    expect(received[0].fields).toMatchObject({ exchange: 'auth', routingKey: 'auth.credential.created' });
    expect(body(received[0])).toMatchObject({ eventVersion: 1, tenantId: tenant, actorType: 'SYSTEM', actorStaffId: null });
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL');
    expect(rows[0].n).toBe(0);
  });

  it('publishes a delivery request with eventId = row id and the capability as expiration, then deletes it', async () => {
    const tenant = randomUUID();
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    const id = await db.run(tenant, (em) =>
      deliveries.write(em, {
        tenantId: tenant,
        type: 'PASSWORD_RECOVERY',
        to: new EmailAddress('ana@example.test'),
        variables: { gymName: 'Gimnasio Norte' },
        capability: new Capability('capability-value-for-test'),
        capabilityExpiresAt: expiresAt,
      }),
    );
    await relay.drain();
    await waitFor(() => received.length === 1, 10_000, 'delivery request');

    const [m] = received;
    expect(m.fields).toMatchObject({ exchange: 'notification', routingKey: 'message.send' });
    expect(m.properties.deliveryMode).toBe(2);
    const expiration = Number(m.properties.expiration);
    expect(expiration).toBeGreaterThan(29 * 60_000);
    expect(expiration).toBeLessThanOrEqual(30 * 60_000);
    expect(body(m)).toMatchObject({
      eventId: id,
      eventType: 'notification.message.send',
      tenantId: tenant,
      actorType: 'SYSTEM',
      payload: {
        type: 'PASSWORD_RECOVERY',
        to: 'ana@example.test',
        variables: { gymName: 'Gimnasio Norte' },
        capability: 'capability-value-for-test',
        capabilityExpiresAt: expiresAt.toISOString(),
      },
    });
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM delivery_outbox');
    expect(rows[0].n).toBe(0);
    expect(await metrics.scrape()).toMatch(new RegExp(`auth_delivery_requests_total\\{tenant="${tenant}",type="PASSWORD_RECOVERY",outcome="published"\\} 1`));
  });

  it('a request with no capability is given the 24-hour ceiling', async () => {
    const tenant = randomUUID();
    await db.run(tenant, (em) =>
      deliveries.write(em, {
        tenantId: tenant,
        type: 'PASSWORD_CHANGED',
        to: new EmailAddress('ana@example.test'),
        variables: { gymName: 'Gimnasio Norte', changedAt: new Date().toISOString() },
      }),
    );
    await relay.drain();
    await waitFor(() => received.length === 1, 10_000, 'delivery request');
    expect(Number(received[0].properties.expiration)).toBeGreaterThan(23.9 * 3_600_000);
    expect(body(received[0]).payload).not.toHaveProperty('capability');
  });

  it('deletes an expired request without publishing it', async () => {
    const tenant = randomUUID();
    await db.run(tenant, (em) =>
      deliveries.write(em, {
        tenantId: tenant,
        type: 'ACTIVATION',
        to: new EmailAddress('ana@example.test'),
        variables: { gymName: 'Gimnasio Norte', staffDisplayName: 'Ana' },
        capability: new Capability('expired-capability-value'),
        capabilityExpiresAt: new Date(Date.now() - 1000),
      }),
    );
    await relay.drain();
    await new Promise((r) => setTimeout(r, 500));

    expect(received).toHaveLength(0);
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM delivery_outbox');
    expect(rows[0].n).toBe(0);
    expect(await metrics.scrape()).toMatch(/outcome="expired_unpublished"\} 1/);
  });

  it('with the broker down rows stay, and a later pass drains them', async () => {
    const tenant = randomUUID();
    await db.run(tenant, async (em) => {
      await outbox.notice(em, { tenantId: tenant, eventType: 'auth.session.revoked', actorStaffId: null, payload: { reason: 'x' } });
      await deliveries.write(em, {
        tenantId: tenant,
        type: 'PASSWORD_CHANGED',
        to: new EmailAddress('ana@example.test'),
        variables: { gymName: 'Gimnasio Norte', changedAt: new Date().toISOString() },
      });
    });

    const down = new Broker('amqp://virtue:virtue@127.0.0.1:1', 60_000);
    await down.start(); // never throws
    const downMetrics = new Metrics();
    await new Relay(db, down, cipher, downMetrics).drain();
    await down.stop();

    const pending = await owner.query(
      `SELECT (SELECT count(*)::int FROM outbox WHERE published_at IS NULL AND attempts = 1) AS notices,
              (SELECT count(*)::int FROM delivery_outbox WHERE attempts = 1) AS deliveries`,
    );
    expect(pending.rows[0]).toEqual({ notices: 1, deliveries: 1 });
    expect(await downMetrics.scrape()).toMatch(/outcome="publish_failed"\} 1/);

    await relay.drain();
    await waitFor(() => received.length === 2, 10_000, 'both drained');
    const left = await owner.query('SELECT count(*)::int AS n FROM delivery_outbox');
    expect(left.rows[0].n).toBe(0);
  });

  it('a row that can never be published does not hold back the ones behind it', async () => {
    const tenant = randomUUID();
    // A full batch of rows sealed under a key this relay does not hold, older than the good one.
    const stale = new DeliveryOutboxService(new OutboxCipher(randomBytes(32).toString('base64')), 24, new Metrics());
    for (let i = 0; i < 101; i++) {
      await db.run(tenant, (em) =>
        stale.write(em, { tenantId: tenant, type: 'PASSWORD_CHANGED', to: new EmailAddress('old@example.test'), variables: { gymName: 'x', changedAt: 'x' } }),
      );
    }
    await relay.drain(); // every stale row fails once
    const good = await db.run(tenant, (em) =>
      deliveries.write(em, { tenantId: tenant, type: 'PASSWORD_CHANGED', to: new EmailAddress('new@example.test'), variables: { gymName: 'x', changedAt: 'x' } }),
    );
    await relay.drain();
    await waitFor(() => received.some((m) => body(m).eventId === good), 10_000, 'the good row');
  });
});
