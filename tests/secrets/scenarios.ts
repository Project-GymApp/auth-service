import { randomUUID } from 'node:crypto';
import { issueCapability } from '../../src/secrets/capabilities';
import amqplib from 'amqplib';
import { AccessService } from '../../src/operators/access.service';
import { activeOperator, bearer, callConsole, codeOf, enter, freshCode, invited, lastLink, operatorMail } from '../support/operators';
import type { RunningService } from '../support/service';
import { waitFor } from '../support/wait';
import { SecretsHarness } from './harness';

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
  'registration: confirmed',
  'registration: refused',
  'operator invited, access set',
  'operator access refused',
  'operator entered, session renewed and ended',
  'operator entrance refused',
  'operator recovery',
  'operator password changed',
] as const;

export type SecretsPath = (typeof REQUIRED_PATHS)[number];

export interface SecretsContext {
  readonly svc: RunningService;
}

export const SCENARIOS: Partial<Record<SecretsPath, (ctx: SecretsContext) => Promise<void>>> = {
  'operator invited, access set': ({ svc }) =>
    prove(svc, 'operator access set', async (h) => {
      const o = await invited(svc);
      h.watch(o.email, o.name, o.key, o.password, o.link);
      const res = await (await callConsole(svc, '/access', { body: { link: o.link, password: o.password, code: codeOf(o.key) } })).text();
      h.watch((JSON.parse(res) as { sessionToken: string }).sessionToken);
      h.record(HOLDER, res);
      await svc.w.relay.drain();
      if ((await operatorMail(svc, o.email)).length) throw new Error('an operator\'s mail stayed in delivery_outbox after the relay drained');
      return () => h.assertSeenIn('broker notification/message.send', o.link);
    }),

  'operator access refused': ({ svc }) =>
    prove(svc, 'operator access refused', async (h) => {
      const o = await invited(svc);
      const forged = `forged-${randomUUID()}`;
      h.watch(o.email, o.name, o.key, o.password, o.link, forged);
      const set = async (link: string, password: string, code: string) => h.record('response', await (await callConsole(svc, '/access', { body: { link, password, code } })).text());
      await set(forged, o.password, codeOf(o.key));
      await set(o.link, 'short-ish', codeOf(o.key));
      await set(o.link, o.password, codeOf(o.key, 0));
      await set(o.link, o.password, 'not a code');
      h.record('response', await (await callConsole(svc, '/access/enrolment', { body: { link: forged } })).text());
      h.record('response', await (await callConsole(svc, '/recovery/redeem', { body: { link: forged, password: o.password } })).text());
    }),

  'operator entered, session renewed and ended': ({ svc }) =>
    prove(svc, 'operator entered', async (h) => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      h.watch(o.email, o.name, o.key, o.password, s.sessionToken, s.accessToken);
      const renewed = await (await callConsole(svc, '/session/renew', { body: { sessionToken: s.sessionToken } })).text();
      h.watch((JSON.parse(renewed) as { accessToken: string }).accessToken);
      h.record(HOLDER, renewed);
      for (const path of ['/session/end', '/session/renew']) h.record('response', await (await callConsole(svc, path, { body: { sessionToken: s.sessionToken } })).text());
    }),

  'operator entrance refused': ({ svc }) =>
    prove(svc, 'operator refused', async (h) => {
      const o = await activeOperator(svc);
      const stranger = `stranger-${randomUUID()}@example.test`;
      const wrong = `wrong password ${randomUUID()}`;
      h.watch(o.email, o.name, o.key, o.password, stranger, wrong);
      const attempt = async (email: string, password: string, code: string) => h.record('response', await (await callConsole(svc, '/session', { body: { email, password, code } })).text());
      await attempt(stranger, o.password, codeOf(o.key));
      await attempt(o.email, o.password, codeOf(o.key, 0));
      for (let i = 0; i < 4; i++) await attempt(o.email, wrong, codeOf(o.key));
      await attempt(o.email, o.password, await freshCode(svc, o));
      await attempt(o.email, o.password, 'not a code');
    }),

  'operator recovery': ({ svc }) =>
    prove(svc, 'operator recovery', async (h) => {
      const o = await activeOperator(svc);
      const stranger = `stranger-${randomUUID()}@example.test`;
      for (const email of [o.email, stranger]) h.record('response', await (await callConsole(svc, '/recovery', { body: { email } })).text());
      await svc.l.operator.get(AccessService).drained();
      const link = await lastLink(svc, o.email);
      const password = `recovered password ${randomUUID()}`;
      h.watch(o.email, o.name, o.key, o.password, stranger, link, password);
      h.record('response', await (await callConsole(svc, '/recovery/redeem', { body: { link, password } })).text());
      return () => h.assertSeenIn('broker notification/message.send', link);
    }),

  'operator password changed': ({ svc }) =>
    prove(svc, 'operator password changed', async (h) => {
      const o = await activeOperator(svc);
      const s = await enter(svc, o);
      const [wrong, next] = [`wrong password ${randomUUID()}`, `changed password ${randomUUID()}`];
      h.watch(o.email, o.name, o.key, o.password, s.sessionToken, s.accessToken, wrong, next);
      for (const currentPassword of [wrong, o.password]) {
        h.record('response', await (await callConsole(svc, '/me/password', { headers: bearer(s), body: { currentPassword, newPassword: next } })).text());
      }
    }),

  'provisioning (operator step 4)': ({ svc }) =>
    prove(svc, 'provisioning', async (h, touched) => {
      const gym = svc.gym();
      touched.push(gym.tenant.tenantId);
      h.watch(gym.owner.email, 'Ana Ruiz Provisioned');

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

      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, gym.owner.email, 'short-ish')).text());
      h.record('response', await (await redeem(svc, gym.tenant.slug, capability, gym.owner.email, secret)).text());
    }),

  'recovery redemption': ({ svc }) =>
    prove(svc, 'recovery redemption', async (h, touched) => {
      const owner = await svc.activatedOwner();
      touched.push(owner.tenant.tenantId);
      const t = owner.tenant.tenantId;
      const { capability } = await svc.w.db.run(t, async (em) => {
        const rows: { id: string }[] = await em.query('SELECT id FROM credentials');
        return issueCapability(em, t, rows[0].id, 'RECOVERY', 30 * 60_000);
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

  'registration: confirmed': ({ svc }) =>
    prove(svc, 'registration confirmed', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const r = svc.stubs.addRegistration(g.tenant.tenantId);
      const secret = `chosen on registering ${randomUUID()}`;
      h.watch(r.link, r.email, secret);
      h.record(HOLDER, await (await registration(svc, '/state', g.tenant.slug, r.link)).text());
      const res = await registration(svc, '', g.tenant.slug, r.link, secret);
      if (res.status !== 200) throw new Error(`registration answered ${res.status}`);
      h.record(HOLDER, await res.text());
    }),

  'registration: refused': ({ svc }) =>
    prove(svc, 'registration refused', async (h, touched) => {
      const g = await svc.activatedOwner();
      touched.push(g.tenant.tenantId);
      const r = svc.stubs.addRegistration(g.tenant.tenantId);
      const secret = `never set secret ${randomUUID()}`;
      const forged = `forged-${randomUUID()}`;
      h.watch(r.link, r.email, secret, forged, 'short-ish');
      h.record('response', await (await registration(svc, '', g.tenant.slug, forged, secret)).text());
      h.record('response', await (await registration(svc, '', g.tenant.slug, r.link, 'short-ish')).text());
      svc.stubs.mode.people = 'refuse';
      h.record('response', await (await registration(svc, '', g.tenant.slug, r.link, secret)).text());
      svc.stubs.mode.people = 'answer';
    }),

  'staff deactivated': ({ svc }) =>
    prove(svc, 'staff deactivated', async (h, touched) => {
      const g = await svc.activatedOwner();
      const t = g.tenant.tenantId;
      touched.push(t);
      const { refreshToken } = await svc.session(g, g.secret);
      const { capability } = await svc.w.db.run(t, async (em) => {
        const rows: { id: string }[] = await em.query('SELECT id FROM credentials');
        return issueCapability(em, t, rows[0].id, 'RECOVERY', 30 * 60_000);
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

const HOLDER = 'response to the holder';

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

function registration(svc: RunningService, step: '' | '/state', tenantSlug: string, capability: string, secret?: string): Promise<Response> {
  return svc.api(`/api/v1/auth/registration${step}`, { method: 'POST', body: { tenantSlug, capability, ...(secret ? { secret } : {}) } });
}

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
      w === HOLDER ||
      w === 'broker notification/message.send' ||
      w === 'outbound people POST /internal/v1/people/resolve-login' ||
      w.startsWith('outbound people POST /internal/v1/registrations/'),
  });
}
