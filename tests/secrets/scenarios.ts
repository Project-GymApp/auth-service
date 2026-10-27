import { randomUUID } from 'node:crypto';
import { withTenant } from '../../src/persistence/db';
import { issueCapability } from '../../src/domain/capabilities';
import type { RunningService } from '../support/service';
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
};

function redeem(svc: RunningService, tenantSlug: string, capability: string, email: string, secret: string): Promise<Response> {
  return svc.api('/api/v1/auth/secret', { method: 'POST', body: { tenantSlug, capability, email, secret } });
}

/**
 * Runs `action` under capture, drains the relay, then searches everything.
 *
 * Two places legitimately carry an address or capability, and only these:
 * the C1 body to People (FR-070) and the delivery request to Notification
 * (FR-009a). Each is allowed by name.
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
    allow: (w) => w === 'broker notification/message.send' || w === 'outbound people POST /internal/v1/people/resolve-login',
  });
}
