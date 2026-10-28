import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import amqplib, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { withTenant } from '../../src/persistence/db';
import { issueCapability } from '../../src/domain/capabilities';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * Joint contract with 005 for the delivery request (005 contracts/delivery.md,
 * FR-009c, FR-067).
 *
 * All three types are produced the way the service produces them - by
 * provisioning, recovery and a password change - drained by the real relay,
 * captured off the real broker, and then:
 *
 * 1. checked against the contract's publication rules, and
 * 2. handed to Notification's OWN validator, from its repository. If either
 *    side changes so the other would refuse the message, this fails.
 *
 * The repository comes from NOTIFICATION_REPO, defaulting to the sibling
 * folder. A missing one FAILS this test; it is never skipped.
 */
const NOTIFICATION_REPO = process.env.NOTIFICATION_REPO ?? resolve(__dirname, '..', '..', '..', 'notification-service');

interface Validator {
  validate(raw: unknown): { outcome: string; reason?: string };
}

/** A module of Notification's own source. Missing is a failure, never a skip. */
function fromNotification<T>(...path: string[]): T {
  const file = join(NOTIFICATION_REPO, 'src', ...path);
  if (!existsSync(file)) throw new Error(`${file} not found - set NOTIFICATION_REPO to the notification-service checkout`);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(file) as T;
}

const loadValidator = () => fromNotification<Validator>('consumer', 'validate.ts');

describe('contract: delivery requests, jointly with 005', () => {
  let svc: RunningService;
  let conn: ChannelModel;
  let ch: Channel;
  let captured: ConsumeMessage[];
  const byType = new Map<string, ConsumeMessage>();

  beforeAll(async () => {
    svc = await RunningService.start();
    conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
    ch = await conn.createChannel();
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, 'notification', 'message.send');
    captured = [];
    await ch.consume(q.queue, (m) => m && captured.push(m), { noAck: true });

    // ACTIVATION by provisioning, PASSWORD_RECOVERY by recovery, PASSWORD_CHANGED by a change.
    const g = await svc.activatedOwner();
    const t = g.tenant.tenantId;
    await svc.recover(g);
    const { accessToken } = await svc.session(g, g.secret);
    await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: 'a changed secret for 005', email: g.owner.email });
    const fresh = svc.gym();
    await svc.provisionOwner(fresh);
    // and one recovery issued straight to the domain, to have a capability expiring soon
    await withTenant(t, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM credentials');
      return issueCapability(tx, t, rows[0].id, 'RECOVERY', 30 * 60_000);
    });

    const mine = (m: ConsumeMessage) => [t, fresh.tenant.tenantId].includes(JSON.parse(m.content.toString()).tenantId);
    await waitFor(async () => {
      await svc.w.relay.drain();
      for (const m of captured.filter(mine)) byType.set(JSON.parse(m.content.toString()).payload.type, m);
      return byType.size === 3;
    }, 15_000, 'one message of each type');
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await svc.close();
  });

  const body = (m: ConsumeMessage) => JSON.parse(m.content.toString());

  it.each(['ACTIVATION', 'PASSWORD_RECOVERY', 'PASSWORD_CHANGED'])('%s - published as the contract states', (type) => {
    const m = byType.get(type)!;
    expect(m.fields).toMatchObject({ exchange: 'notification', routingKey: 'message.send' });
    expect(m.properties.deliveryMode).toBe(2); // persistent
    const env = body(m);
    expect(Object.keys(env).sort()).toEqual(
      ['actorStaffId', 'actorType', 'eventId', 'eventType', 'eventVersion', 'occurredAt', 'payload', 'tenantId', 'traceparent'].sort(),
    );
    expect(env).toMatchObject({ eventType: 'notification.message.send', eventVersion: 1, actorType: 'SYSTEM', actorStaffId: null });
    expect(m.properties.messageId).toBe(env.eventId);

    const carries = type !== 'PASSWORD_CHANGED';
    expect('capability' in env.payload).toBe(carries);
    expect('capabilityExpiresAt' in env.payload).toBe(carries);
    const expiration = Number(m.properties.expiration);
    expect(expiration).toBeGreaterThan(0);
    if (carries) {
      // FR-009c: the broker drops it no later than the capability expires.
      const remaining = Date.parse(env.payload.capabilityExpiresAt) - Date.parse(env.occurredAt);
      expect(expiration).toBeLessThanOrEqual(remaining);
    }
  });

  it.each(['ACTIVATION', 'PASSWORD_RECOVERY', 'PASSWORD_CHANGED'])("%s - accepted by Notification's own validator", (type) => {
    const { validate } = loadValidator();
    expect(validate(body(byType.get(type)!))).toMatchObject({ outcome: 'ok' });
  });

  it('variables are exactly what each type requires in 005\'s catalogue - no more', () => {
    const { CATALOGUE } = fromNotification<{ CATALOGUE: Record<string, { requiredVariables: readonly string[] }> }>('templates', 'catalogue.ts');
    for (const [type, m] of byType) {
      expect({ type, variables: Object.keys(body(m).payload.variables).sort() }).toEqual({
        type,
        variables: [...CATALOGUE[type].requiredVariables].sort(),
      });
    }
  });

  it("the validator is really 005's: it refuses a message we would never send", () => {
    const { validate } = loadValidator();
    const broken = body(byType.get('ACTIVATION')!);
    delete broken.payload.variables.gymSlug;
    expect(validate(broken)).toMatchObject({ outcome: 'abandon' });
  });
});
