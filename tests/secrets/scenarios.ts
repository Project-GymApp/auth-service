import { randomUUID } from 'node:crypto';
import { withTenant } from '../../src/persistence/db';
import { issueCapability } from '../../src/domain/capabilities';
import amqplib from 'amqplib';
import type { RunningService } from '../support/service';
import { waitFor } from '../support/wait';
import { SecretsHarness } from './harness';

/**
 * The paths FR-004 and SC-003-SC-006 require proven, success and failure
 * alike. Each phase that builds a path registers its scenario here: run the
 * path end to end under a SecretsHarness, drain the relay, assert clean and
 * assert delivery_outbox empty.
 */
export const REQUIRED_PATHS = [
  'provisioning (operator step 4)',
  'activation redemption',
  'sign-in: success',
  'sign-in: wrong password',
  'sign-in: unknown person',
  'sign-in: credential not set',
  'sign-in: locked',
  'sign-in: dependency unavailable',
  'renewal: success',
  'renewal: refused',
  'sign-out',
  'recovery: issued',
  'recovery: unknown person',
  'recovery redemption',
  'redemption: bad capability',
  'self-service change',
  'self-service change: wrong current secret',
  'staff deactivated',
] as const;

export type SecretsPath = (typeof REQUIRED_PATHS)[number];

export interface SecretsContext {
  readonly svc: RunningService;
}

export const SCENARIOS: Partial<Record<SecretsPath, (ctx: SecretsContext) => Promise<void>>> = {
  'provisioning (operator step 4)': ({ svc }) =>
    prove(svc, 'provisioning', async (h, touched) => {
      const gym = svc.gym();
      touched.push(gym.tenant.tenantId);
      h.watch(gym.owner.email, 'Ana Ruiz Provisioned');

      // Failure paths first: a dependency down, and a staff session presented.
      svc.stubs.mode.people = 'refuse';
      h.record('response', await (await svc.provisionOwner(gym, 'Ana Ruiz Provisioned')).text());
      svc.stubs.mode.people = 'answer';
      h.record('response', await (await svc.provisionOwnerWith(gym, { authorization: 'Bearer x.y.z' }, 'Ana Ruiz Provisioned')).text());

      const ok = await svc.provisionOwner(gym, 'Ana Ruiz Provisioned');
      h.record('response', await ok.text());
      const capability = await svc.latestCapability(gym.tenant.tenantId);
      h.watch(capability);
      return () => h.assertSeenIn('broker notification/message.send', capability);
    }),

  'activation redemption': ({ svc }) =>
    prove(svc, 'activation redemption', async (h, touched) => {
      const gym = svc.gym();
      touched.push(gym.tenant.tenantId);
      await svc.provisionOwner(gym);
      const capability = await svc.latestCapability(gym.tenant.tenantId);
      const secret = `activation secret ${randomUUID()}`;
      h.watch(gym.owner.email, capability, secret);

      // Too short a secret is refused - and not echoed.
      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, gym.owner.email, 'short-ish')).text());
      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, gym.owner.email, secret)).text());
    }),

  'recovery redemption': ({ svc }) =>
    prove(svc, 'recovery redemption', async (h, touched) => {
      const owner = await svc.activatedOwner();
      touched.push(owner.tenant.tenantId);
      const t = owner.tenant.tenantId;
      const { capability } = await withTenant(t, async (tx) => {
        const { rows } = await tx.query<{ id: string }>('SELECT id FROM credentials');
        return issueCapability(tx, t, rows[0].id, 'RECOVERY', 30 * 60_000);
      });
      const secret = `recovered secret ${randomUUID()}`;
      h.watch(owner.owner.email, capability, owner.secret, secret);
      h.record('response', await (await redeem(svc, owner.tenant.slug, capability.reveal(), owner.owner.email, secret)).text());
      return () => h.assertSeenIn('broker notification/message.send', owner.owner.email);
    }),

  'redemption: bad capability': ({ svc }) =>
    prove(svc, 'redemption refused', async (h, touched) => {
      const gym = svc.gym();
      touched.push(gym.tenant.tenantId);
      await svc.provisionOwner(gym);
      const capability = await svc.latestCapability(gym.tenant.tenantId);
      const forged = `forged-${randomUUID()}`;
      const secret = `refused secret ${randomUUID()}`;
      const stranger = `stranger-${randomUUID().slice(0, 8)}@example.test`;
      h.watch(gym.owner.email, capability, forged, secret, stranger);

      h.record('response', await (await redeem(svc, gym.tenant.slug, forged, gym.owner.email, secret)).text());
      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, stranger, secret)).text());
      h.record('response', await (await redeem(svc, 'no-such-gym', capability, gym.owner.email, secret)).text());
      svc.stubs.mode.organization = 'refuse';
      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, gym.owner.email, secret)).text());
      svc.stubs.mode.organization = 'answer';
    }),

  'sign-in: success': ({ svc }) =>
    prove(svc, 'sign-in success', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      h.watch(g.owner.email, g.secret);
      const res = await svc.signIn(g, g.secret);
      const body = await res.text();
      const refreshToken = JSON.parse(body).refreshToken as string;
      h.watch(refreshToken);
      // The pair's holder is its one legitimate destination.
      h.record(HOLDER, body);
      return () => h.assertSeenIn(HOLDER, refreshToken);
    }),

  'sign-in: wrong password': ({ svc }) =>
    signInRefusal(svc, 'sign-in wrong password', async (g) => svc.signIn(g, `not the secret ${randomUUID()}`)),

  'sign-in: unknown person': ({ svc }) =>
    signInRefusal(svc, 'sign-in unknown person', async (g, h) => {
      const stranger = `stranger-${randomUUID().slice(0, 8)}@example.test`;
      h.watch(stranger);
      return svc.signIn(g, g.secret, stranger);
    }),

  'sign-in: credential not set': ({ svc }) =>
    prove(svc, 'sign-in not set', async (h, touched) => {
      const g = svc.gym();
      touched.push(g.tenant.tenantId);
      await svc.provisionOwner(g);
      g.tenant.provisioningState = 'COMPLETE';
      const attempt = `guessed secret ${randomUUID()}`;
      h.watch(g.owner.email, attempt, await svc.latestCapability(g.tenant.tenantId));
      h.record('response', await (await svc.signIn(g, attempt)).text());
    }),

  'sign-in: locked': ({ svc }) =>
    signInRefusal(svc, 'sign-in locked', async (g, h) => {
      for (let i = 0; i < 5; i++) {
        const wrong = `wrong secret ${i} ${randomUUID()}`;
        h.watch(wrong);
        h.record('response', await (await svc.signIn(g, wrong)).text());
      }
      return svc.signIn(g, g.secret);
    }),

  'sign-in: dependency unavailable': ({ svc }) =>
    signInRefusal(svc, 'sign-in dependency unavailable', async (g, h) => {
      svc.stubs.mode.organization = 'hang';
      h.record('response', await (await svc.signIn(g, g.secret)).text());
      svc.stubs.mode.organization = 'answer';
      svc.stubs.mode.people = 'refuse';
      try {
        return await svc.signIn(g, g.secret);
      } finally {
        svc.stubs.mode.people = 'answer';
      }
    }),

  'renewal: success': ({ svc }) =>
    prove(svc, 'renewal success', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const first = await svc.session(g, g.secret);
      h.watch(g.owner.email, g.secret, first.refreshToken);
      const body = await (await svc.refresh(first.refreshToken)).text();
      const next = JSON.parse(body).refreshToken as string;
      h.watch(next);
      h.record(HOLDER, body);
      return () => h.assertSeenIn(HOLDER, next);
    }),

  'renewal: refused': ({ svc }) =>
    prove(svc, 'renewal refused', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const { refreshToken } = await svc.session(g, g.secret);
      const forged = `forged-refresh-${randomUUID()}`;
      h.watch(g.owner.email, g.secret, refreshToken, forged);
      h.record('response', await (await svc.refresh(forged)).text());
      svc.stubs.mode.people = 'refuse';
      h.record('response', await (await svc.refresh(refreshToken)).text());
      svc.stubs.mode.people = 'answer';
      await svc.revoke(refreshToken);
      h.record('response', await (await svc.refresh(refreshToken)).text());
    }),

  'sign-out': ({ svc }) =>
    prove(svc, 'sign-out', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const { refreshToken } = await svc.session(g, g.secret);
      h.watch(g.owner.email, g.secret, refreshToken);
      h.record('response', await (await svc.revoke(refreshToken)).text());
      h.record('response', await (await svc.revoke(refreshToken)).text());
    }),

  'recovery: issued': ({ svc }) =>
    prove(svc, 'recovery issued', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      h.watch(g.owner.email, g.secret);
      // Failure paths first: People down, then Organization down.
      for (const service of ['people', 'organization'] as const) {
        svc.stubs.mode[service] = 'refuse';
        h.record('response', await (await svc.recover(g)).text());
        svc.stubs.mode[service] = 'answer';
      }
      h.record('response', await (await svc.recover(g)).text());
      const capability = await svc.latestCapability(g.tenant.tenantId);
      h.watch(capability);
      return () => h.assertSeenIn('broker notification/message.send', capability);
    }),

  'recovery: unknown person': ({ svc }) =>
    prove(svc, 'recovery unknown person', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const stranger = `stranger-${randomUUID().slice(0, 8)}@example.test`;
      const client = svc.stubs.addStaff(g.tenant.tenantId, { staffId: null, staffStatus: null });
      h.watch(stranger, client.email, g.owner.email);
      h.record('response', await (await svc.recover(g, stranger)).text());
      h.record('response', await (await svc.recover(g, client.email)).text());
      h.record('response', await (await svc.recover(g, g.owner.email, 'no-such-gym')).text());
    }),

  'self-service change': ({ svc }) =>
    prove(svc, 'self-service change', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const { accessToken, refreshToken } = await svc.session(g, g.secret);
      const next = `changed secret ${randomUUID()}`;
      h.watch(g.owner.email, g.secret, next, refreshToken);
      // Failure paths: bounds, People down.
      h.record('response', await (await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: 'short', email: g.owner.email })).text());
      svc.stubs.mode.people = 'refuse';
      h.record('response', await (await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: next, email: g.owner.email })).text());
      svc.stubs.mode.people = 'answer';
      const body = await (await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: next, email: g.owner.email })).text();
      const fresh = JSON.parse(body).refreshToken as string;
      h.watch(fresh);
      h.record(HOLDER, body);
      return () => h.assertSeenIn('broker notification/message.send', g.owner.email);
    }),

  'self-service change: wrong current secret': ({ svc }) =>
    prove(svc, 'self-service change refused', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const { accessToken } = await svc.session(g, g.secret);
      const guess = `a wrong guess ${randomUUID()}`;
      const next = `never set secret ${randomUUID()}`;
      const colleague = svc.stubs.addStaff(g.tenant.tenantId);
      h.watch(g.owner.email, g.secret, guess, next, colleague.email);
      h.record('response', await (await svc.changeSecret(accessToken, { currentSecret: guess, newSecret: next, email: g.owner.email })).text());
      h.record('response', await (await svc.changeSecret(accessToken, { currentSecret: g.secret, newSecret: next, email: colleague.email })).text());
    }),

  'staff deactivated': ({ svc }) =>
    prove(svc, 'staff deactivated', async (h, touched) => {
      const g = await svc.activatedOwner();
      const t = g.tenant.tenantId;
      touched.push(t);
      const { refreshToken } = await svc.session(g, g.secret);
      const { capability } = await withTenant(t, async (tx) => {
        const { rows } = await tx.query<{ id: string }>('SELECT id FROM credentials');
        return issueCapability(tx, t, rows[0].id, 'RECOVERY', 30 * 60_000);
      });
      h.watch(g.owner.email, g.secret, refreshToken, capability);

      const conn = await amqplib.connect(process.env.TEST_AMQP_URL!);
      const ch = await conn.createChannel();
      const body = {
        eventId: randomUUID(),
        eventType: 'people.staff.deactivated',
        eventVersion: 1,
        tenantId: t,
        occurredAt: new Date().toISOString(),
        actorType: 'SYSTEM',
        actorStaffId: null,
        payload: { staffId: g.owner.staffId },
      };
      ch.publish('virtue.people', body.eventType, Buffer.from(JSON.stringify(body)));
      await ch.close();
      await conn.close();
      await waitFor(
        async () => (await svc.owner.query('SELECT 1 FROM credentials WHERE staff_id = $1', [g.owner.staffId])).rowCount === 0,
        10_000,
        'credential destroyed',
      );
      h.record('response', await (await svc.refresh(refreshToken)).text());
    }),
};

/** Where a token pair legitimately goes: back to the person who asked for it. */
const HOLDER = 'response to the holder';

/** A refusal against an activated owner: the attempt's response is searched along with everything else. */
function signInRefusal(
  svc: RunningService,
  where: string,
  attempt: (g: Awaited<ReturnType<RunningService['activatedOwner']>>, h: SecretsHarness) => Promise<Response>,
): Promise<void> {
  return prove(svc, where, async (h, touched) => {
    const g = await svc.activatedOwner();
    touched.push(g.tenant.tenantId);
    h.watch(g.owner.email, g.secret);
    const res = await attempt(g, h);
    if (res.status !== 401) throw new Error(`${where}: expected 401, got ${res.status}`);
    h.record('response', await res.text());
  });
}

function redeem(svc: RunningService, tenantSlug: string, capability: string, email: string, secret: string): Promise<Response> {
  return svc.api('/api/v1/auth/secret', { method: 'POST', body: { tenantSlug, capability, email, secret } });
}

/**
 * Runs `action` under capture, drains the relay, then searches everything.
 *
 * Three places legitimately carry a watched value, and only these: the C1
 * body to People (FR-070), the delivery request to Notification (FR-009a),
 * and a token pair handed back to the person who asked for it. Each is
 * allowed by name.
 */
async function prove(
  svc: RunningService,
  where: string,
  action: (h: SecretsHarness, touched: string[]) => Promise<void | (() => void)>,
): Promise<void> {
  const h = new SecretsHarness();
  const touched: string[] = [];
  svc.stubs.requests.length = 0;
  await h.captureBroker(process.env.TEST_AMQP_URL!);
  h.captureOutput();
  let control: void | (() => void);
  try {
    control = await action(h, touched);
    await svc.w.relay.drain();
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    h.stopCapturing();
    await h.stopBroker();
  }

  h.record('metrics', await svc.w.metrics.scrape());
  for (const r of svc.stubs.requests) {
    h.record(`outbound ${r.service} ${r.method} ${r.path}`, r.body, r.headers);
  }
  await h.captureDatabase(svc.owner);
  await h.assertDeliveryOutboxEmpty(svc.owner, where, touched);
  control?.();
  h.assertClean(where, {
    allow: (w) =>
      w === HOLDER || w === 'broker notification/message.send' || w === 'outbound people POST /internal/v1/people/resolve-login',
  });
}
