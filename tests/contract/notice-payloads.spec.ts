import { randomUUID } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { SecretsHarness } from '../secrets/harness';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

const PAYLOAD_KEYS: Record<string, string[]> = {
  'auth.role.changed': ['change', 'roleId', 'roleName'],
  'auth.staffPermissions.changed': ['staffId'],
  'auth.session.revoked': ['reason', 'staffId'],
  'auth.credential.created': ['staffId'],
  'auth.credential.destroyed': ['staffId'],
  'auth.secret.changed': ['occasion', 'staffId'],
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('contract: published notices carry no personal data', () => {
  let svc: RunningService;
  let conn: ChannelModel;
  let ch: Channel;
  const notices: ConsumeMessage[] = [];
  const h = new SecretsHarness();

  beforeAll(async () => {
    svc = await RunningService.start();
    conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
    ch = await conn.createChannel();
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, 'auth', 'auth.#');
    await ch.consume(q.queue, (m) => m && notices.push(m), { noAck: true });

    const g = await svc.activatedOwner('owner secret for notices');
    const session = await svc.session(g, g.secret);
    h.watch(g.owner.email, g.secret, session.refreshToken, session.accessToken);
    const displayName = `Ana Notices ${randomUUID().slice(0, 6)}`;
    h.watch(displayName);
    await svc.provisionOwner(g, displayName);
    h.watch(await svc.latestCapability(g.tenant.tenantId));

    const token = session.accessToken;
    const role = (await (await svc.authed(token, '/api/v1/roles', { method: 'POST', body: { name: 'Recepción', permissions: ['clients.read'] } })).json()) as {
      roleId: string;
    };
    const employee = await svc.employee(g);
    h.watch(employee.owner.email, employee.secret);
    await svc.authed(token, `/api/v1/staff/${employee.owner.staffId}/roles/${role.roleId}`, { method: 'PUT' });
    const empSession = await svc.session(employee, employee.secret);
    h.watch(empSession.refreshToken);
    await svc.revoke(empSession.refreshToken);

    const body = {
      eventId: randomUUID(),
      eventType: 'people.staff.deactivated',
      eventVersion: 1,
      tenantId: g.tenant.tenantId,
      occurredAt: new Date().toISOString(),
      actorType: 'SYSTEM',
      actorStaffId: null,
      payload: { staffId: employee.owner.staffId },
    };
    ch.publish('virtue.people', body.eventType, Buffer.from(JSON.stringify(body)));

    const types = () => new Set(notices.map((m) => m.fields.routingKey));
    await waitFor(async () => {
      await svc.w.relay.drain();
      return Object.keys(PAYLOAD_KEYS).every((t) => types().has(t));
    }, 15_000, 'all six notice types');
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await svc.close();
  });

  const envelopes = () => notices.map((m) => JSON.parse(m.content.toString()));

  it.each(Object.keys(PAYLOAD_KEYS))('%s carries exactly its contracted payload', (type) => {
    const mine = envelopes().filter((e) => e.eventType === type);
    expect(mine.length).toBeGreaterThan(0);
    for (const e of mine) {
      expect(Object.keys(e.payload).sort()).toEqual(PAYLOAD_KEYS[type]);
      expect(e.tenantId).toMatch(UUID);
      expect(['STAFF', 'SYSTEM']).toContain(e.actorType);
      for (const [key, value] of Object.entries(e.payload as Record<string, unknown>)) {
        if (key.endsWith('Id')) expect(value === null || UUID.test(String(value))).toBe(true);
      }
    }
  });

  it('closed-set values stay in their sets', () => {
    for (const e of envelopes()) {
      if (e.eventType === 'auth.role.changed') expect(['CREATED', 'RENAMED', 'RECOMPOSED', 'DEACTIVATED', 'REACTIVATED']).toContain(e.payload.change);
      if (e.eventType === 'auth.session.revoked') expect(['SIGNED_OUT', 'SECRET_SET', 'STAFF_DEACTIVATED', 'TENANT_SUSPENDED']).toContain(e.payload.reason);
      if (e.eventType === 'auth.secret.changed') expect(['ACTIVATION', 'RECOVERY', 'CHANGE']).toContain(e.payload.occasion);
    }
  });

  it('no secret, token, capability, address or display name appears in any notice', () => {
    for (const m of notices) h.record(`notice ${m.fields.routingKey}`, m.content.toString());
    h.assertClean('published notices');
  });
});
