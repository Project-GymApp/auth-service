import { randomUUID, createHash } from 'node:crypto';
import amqplib, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { withTenant } from '../../src/database/db';
import { EffectivePermissionsService } from '../../src/permissions/effective-permissions.service';
import { issueCapability } from '../../src/secrets/capabilities';
import { RunningService } from '../support/service';
import { waitFor } from '../support/wait';

type Provisioned = { credentialId: string; roleId: string; activationExpiresAt: string };

/**
 * User Story 1 end to end (FR-011, FR-053, FR-058-FR-060, SC-025): provision,
 * redeem, and what a retry, a client-only person and a recovery redemption do.
 *
 * AS-3 - a never-set credential cannot sign in - through sign-in itself.
 */
describe('provisioning and activation', () => {
  let svc: RunningService;
  let conn: ChannelModel;
  let ch: Channel;
  let published: ConsumeMessage[];

  beforeAll(async () => {
    svc = await RunningService.start();
    conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
    ch = await conn.createChannel();
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, 'notification', 'message.send');
    await ch.consume(q.queue, (m) => m && published.push(m), { noAck: true });
  });

  afterAll(async () => {
    await ch.close();
    await conn.close();
    await svc.close();
  });

  beforeEach(() => {
    published = [];
  });

  const count = async (sql: string, tenantId: string) =>
    (await svc.owner.query(`SELECT count(*)::int AS n FROM ${sql}`, [tenantId])).rows[0].n as number;

  it('AS-1: a credential with no secret, the whole catalog, and an activation request to the named address', async () => {
    const gym = svc.gym();
    const res = await svc.provisionOwner(gym, 'Ana Ruiz');
    expect(res.status).toBe(200);
    const { credentialId, roleId } = (await res.json()) as Provisioned;

    const cred = await svc.owner.query('SELECT * FROM credentials WHERE id = $1', [credentialId]);
    expect(cred.rows[0]).toMatchObject({ tenant_id: gym.tenant.tenantId, user_id: gym.owner.userId, password_hash: null });

    const role = await svc.owner.query('SELECT name, protected, status FROM roles WHERE id = $1', [roleId]);
    expect(role.rows[0]).toEqual({ name: 'Dueño', protected: true, status: 'ACTIVE' });
    expect(await count('role_permissions WHERE tenant_id = $1', gym.tenant.tenantId)).toBe(0);

    const perms = await withTenant(gym.tenant.tenantId, (tx) => new EffectivePermissionsService(svc.w.catalog).resolve(tx, gym.owner.staffId!));
    expect(perms).toEqual([...(await svc.w.catalog.all())].sort());

    const [request] = await svc.pendingDeliveries(gym.tenant.tenantId);
    expect(request).toMatchObject({
      type: 'ACTIVATION',
      to: gym.owner.email,
      variables: { gymName: gym.tenant.name, gymSlug: gym.tenant.slug, staffDisplayName: 'Ana Ruiz' },
    });
    expect(request.capability).toBeTruthy();

    const created = await svc.notices(gym.tenant.tenantId, 'auth.credential.created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorType: 'SYSTEM', payload: { staffId: gym.owner.staffId } });

    // The relay hands it to Notification, with the capability's expiry as the message's.
    // The relay runs on a timer in production; here each poll is one pass.
    await waitFor(async () => {
      await svc.w.relay.drain();
      return published.some((m) => JSON.parse(m.content.toString()).tenantId === gym.tenant.tenantId);
    }, 10_000, 'activation published');
    const msg = published.find((m) => JSON.parse(m.content.toString()).tenantId === gym.tenant.tenantId)!;
    expect(Number(msg.properties.expiration)).toBeGreaterThan(71.9 * 3_600_000);
    expect(await count('delivery_outbox WHERE tenant_id = $1', gym.tenant.tenantId)).toBe(0);
  });

  it('AS-2: redeeming sets the secret, retires the capability, and sends no password-changed notice', async () => {
    const gym = svc.gym();
    await svc.provisionOwner(gym);
    const capability = await svc.latestCapability(gym.tenant.tenantId);
    await svc.owner.query('DELETE FROM delivery_outbox WHERE tenant_id = $1', [gym.tenant.tenantId]);

    const res = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, capability, email: gym.owner.email, secret: 'correct horse battery staple' },
    });
    expect(res.status).toBe(204);

    const cred = await svc.owner.query('SELECT password_hash, password_changed_at, failed_attempts FROM credentials WHERE staff_id = $1', [gym.owner.staffId]);
    expect(cred.rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(cred.rows[0].password_changed_at).not.toBeNull();
    const cap = await svc.owner.query('SELECT retired_reason FROM secret_capabilities WHERE token_hash = $1', [
      createHash('sha256').update(capability).digest(),
    ]);
    expect(cap.rows[0].retired_reason).toBe('USED');
    expect(await svc.notices(gym.tenant.tenantId, 'auth.secret.changed')).toEqual([
      expect.objectContaining({ actorType: 'STAFF', payload: { staffId: gym.owner.staffId, occasion: 'ACTIVATION' } }),
    ]);
    expect(await svc.pendingDeliveries(gym.tenant.tenantId)).toEqual([]);
  });

  it('AS-3: a never-set credential holds no hash, and sign-in is refused like any other refusal', async () => {
    const gym = svc.gym();
    await svc.provisionOwner(gym);
    gym.tenant.provisioningState = 'COMPLETE';
    const { rows } = await svc.owner.query('SELECT password_hash FROM credentials WHERE staff_id = $1', [gym.owner.staffId]);
    expect(rows[0].password_hash).toBeNull();

    const unset = await svc.signIn(gym, 'any secret at all here');
    const wrong = await svc.signIn(gym, 'any secret at all here', 'nobody@example.test');
    expect(unset.status).toBe(401);
    const strip = async (r: Response) => {
      const b = (await r.json()) as Record<string, unknown>;
      delete b.correlationId;
      return b;
    };
    expect(await strip(unset)).toEqual(await strip(wrong));
  });

  it('AS-4, SC-025: a retry creates nothing twice, keeps a renamed role, and supersedes the first capability', async () => {
    const gym = svc.gym();
    const first = (await (await svc.provisionOwner(gym)).json()) as Provisioned;
    const firstCapability = await svc.latestCapability(gym.tenant.tenantId);
    await svc.owner.query("UPDATE roles SET name = 'Propietario' WHERE id = $1", [first.roleId]);

    const again = await svc.provisionOwner(gym);
    expect(again.status).toBe(200);
    const second = await again.json();
    expect(second).toMatchObject({ credentialId: first.credentialId, roleId: first.roleId });

    const t = gym.tenant.tenantId;
    expect(await count('credentials WHERE tenant_id = $1', t)).toBe(1);
    expect(await count('roles WHERE tenant_id = $1', t)).toBe(1);
    expect(await count('staff_roles WHERE tenant_id = $1', t)).toBe(1);
    expect(await svc.notices(t, 'auth.credential.created')).toHaveLength(1);

    const caps = await svc.owner.query('SELECT retired_reason FROM secret_capabilities WHERE tenant_id = $1 ORDER BY issued_at', [t]);
    expect(caps.rows.map((r) => r.retired_reason)).toEqual(['SUPERSEDED', null]);
    const stale = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, capability: firstCapability, email: gym.owner.email, secret: 'correct horse battery staple' },
    });
    expect(stale.status).toBe(401);
  });

  it('AS-5: a person with no employee profile in that gym is refused, and nothing is created', async () => {
    const gym = svc.gym();
    const client = svc.stubs.addStaff(gym.tenant.tenantId, { staffId: null, staffStatus: null });
    const res = await svc.operator(`/operator/v1/tenants/${gym.tenant.tenantId}/owner`, {
      method: 'PUT',
      body: { staffId: randomUUID(), email: client.email, displayName: 'Cliente' },
    });
    expect(res.status).toBe(404);
    const t = gym.tenant.tenantId;
    expect(await count('credentials WHERE tenant_id = $1', t)).toBe(0);
    expect(await count('roles WHERE tenant_id = $1', t)).toBe(0);
    expect(await count('delivery_outbox WHERE tenant_id = $1', t)).toBe(0);
  });

  it('concurrent redemptions of one capability: exactly one wins', async () => {
    const gym = svc.gym();
    await svc.provisionOwner(gym);
    const capability = await svc.latestCapability(gym.tenant.tenantId);
    const body = { tenantSlug: gym.tenant.slug, capability, email: gym.owner.email, secret: 'correct horse battery staple' };
    const statuses = await Promise.all([1, 2, 3].map(() => svc.api('/api/v1/auth/secret', { method: 'POST', body }).then((r) => r.status)));
    expect(statuses.sort()).toEqual([204, 401, 401]);
  });

  it('a recovery redemption revokes live sessions and requests a password-changed notice', async () => {
    const owner = await svc.activatedOwner();
    const t = owner.tenant.tenantId;
    await svc.owner.query('DELETE FROM delivery_outbox WHERE tenant_id = $1', [t]);
    await svc.owner.query(
      `INSERT INTO refresh_tokens (tenant_id, staff_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')`,
      [t, owner.owner.staffId, createHash('sha256').update(randomUUID()).digest()],
    );
    const { capability } = await withTenant(t, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM credentials');
      return issueCapability(tx, t, rows[0].id, 'RECOVERY', 30 * 60_000);
    });

    const res = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: owner.tenant.slug, capability: capability.reveal(), email: owner.owner.email, secret: 'a brand new secret value' },
    });
    expect(res.status).toBe(204);

    const live = await svc.owner.query('SELECT revoked_reason FROM refresh_tokens WHERE staff_id = $1', [owner.owner.staffId]);
    expect(live.rows.map((r) => r.revoked_reason)).toEqual(['SECRET_SET']);
    expect(await svc.notices(t, 'auth.session.revoked')).toEqual([
      expect.objectContaining({ payload: { staffId: owner.owner.staffId, reason: 'SECRET_SET' } }),
    ]);
    const [changed] = await svc.pendingDeliveries(t);
    expect(changed).toMatchObject({ type: 'PASSWORD_CHANGED', to: owner.owner.email, variables: { gymName: owner.tenant.name } });
    expect(changed).not.toHaveProperty('capability');
    expect(Date.parse(changed.variables.changedAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('a lock and failure count are cleared by setting a secret', async () => {
    const gym = svc.gym();
    await svc.provisionOwner(gym);
    await svc.owner.query("UPDATE credentials SET failed_attempts = 5, locked_until = now() + interval '15 minutes' WHERE staff_id = $1", [
      gym.owner.staffId,
    ]);
    const capability = await svc.latestCapability(gym.tenant.tenantId);
    await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, capability, email: gym.owner.email, secret: 'correct horse battery staple' },
    });
    const { rows } = await svc.owner.query('SELECT failed_attempts, locked_until FROM credentials WHERE staff_id = $1', [gym.owner.staffId]);
    expect(rows[0]).toEqual({ failed_attempts: 0, locked_until: null });
  });
});
