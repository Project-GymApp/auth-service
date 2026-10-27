import { API_CONTROLLERS, OPERATOR_CONTROLLERS } from '../../src/app';
import { withTenant } from '../../src/persistence/db';
import { issueCapability } from '../../src/domain/capabilities';
import { TENANT_SCOPED } from '../support/db';
import { documented, servedRoutes } from '../support/routes';
import { RunningService, type Gym } from '../support/service';

/**
 * Cross-tenant suite (FR-084, FR-086, SC-001, US5 AS-1, AS-2; 002
 * isolation-pattern).
 *
 * Gym A acts against gym B through every route the application serves. Each
 * attempt must answer 404 or the uniform refusal and leave every one of B's
 * rows exactly as it was. Each case ALSO runs the same request for A's own
 * data and requires it to succeed. Without that control, "nothing works" is
 * indistinguishable from "isolation works" (*The control that suite needs*).
 *
 * A route that is served without a case here fails the suite. Routes
 * documented but not yet built are listed as todo, and become required the
 * moment their controller lands.
 */
type Party = Gym & { secret: string; session: { accessToken: string; refreshToken: string } };

interface Ctx {
  svc: RunningService;
  a: Party;
  b: Party;
}

/** Each case: the attempt against B, which must not succeed, then the control for A, which must. */
const CASES: Record<string, (ctx: Ctx) => Promise<void>> = {
  'post /api/v1/auth/sign-in': async ({ svc, a, b }) => {
    // A's own email and secret, under B's short code.
    expect((await svc.signIn(a, a.secret, a.owner.email, b.tenant.slug)).status).toBe(401);
    const own = await svc.signIn(a, a.secret);
    expect(own.status).toBe(200);
  },

  'post /api/v1/auth/refresh': async ({ svc, a, b }) => {
    const pair = await svc.session(a, a.secret);
    expect((await svc.refresh(withTenantPrefix(pair.refreshToken, b.tenant.tenantId))).status).toBe(401);
    expect((await svc.refresh(pair.refreshToken)).status).toBe(200);
  },

  'post /api/v1/auth/revoke': async ({ svc, a, b }) => {
    const pair = await svc.session(a, a.secret);
    expect((await svc.revoke(withTenantPrefix(pair.refreshToken, b.tenant.tenantId))).status).toBe(204);
    // The forged revocation reached nothing: A's token still renews.
    expect((await svc.refresh(pair.refreshToken)).status).toBe(200);
  },

  'post /api/v1/auth/secret': async ({ svc, a, b }) => {
    const t = a.tenant.tenantId;
    const { capability } = await withTenant(t, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM credentials');
      return issueCapability(tx, t, rows[0].id, 'RECOVERY', 30 * 60_000);
    });
    const body = (tenantSlug: string) => ({
      tenantSlug,
      capability: capability.reveal(),
      email: a.owner.email,
      secret: a.secret,
    });
    expect((await svc.api('/api/v1/auth/secret', { method: 'POST', body: body(b.tenant.slug) })).status).toBe(401);
    expect((await svc.api('/api/v1/auth/secret', { method: 'POST', body: body(a.tenant.slug) })).status).toBe(204);
  },

  'put /operator/v1/tenants/{tenantId}/owner': async ({ svc, a, b }) => {
    // Gym A's employee, named as the owner of gym B.
    const res = await svc.operator(`/operator/v1/tenants/${b.tenant.tenantId}/owner`, {
      method: 'PUT',
      body: { staffId: a.owner.staffId, email: a.owner.email, displayName: 'Ana' },
    });
    expect(res.status).toBe(404);
    expect((await svc.provisionOwner(a)).status).toBe(200);
  },

  'get /internal/v1/.well-known/jwks.json': async ({ svc, a, b }) => {
    // Carries no tenant data: the same document whoever asks, with whatever session.
    const as = async (token?: string) =>
      (await svc.api('/internal/v1/.well-known/jwks.json', { headers: token ? { authorization: `Bearer ${token}` } : {} })).text();
    const none = await as();
    expect(await as(a.session.accessToken)).toBe(none);
    expect(await as(b.session.accessToken)).toBe(none);
  },
};

/** The same token, with another gym's id where its tenant prefix goes (research R-003). */
function withTenantPrefix(token: string, tenantId: string): string {
  const bytes = Buffer.from(token, 'base64url');
  Buffer.from(tenantId.replace(/-/g, ''), 'hex').copy(bytes, 0);
  return bytes.toString('base64url');
}

describe('isolation: cross-tenant', () => {
  let svc: RunningService;
  let ctx: Ctx;

  async function party(): Promise<Party> {
    const g = await svc.activatedOwner();
    return { ...g, session: await svc.session(g, g.secret) };
  }

  /** Every row of B's, in every tenant-scoped table and both outboxes. */
  async function snapshot(tenantId: string): Promise<string> {
    const tables = [...TENANT_SCOPED, 'outbox', 'delivery_outbox'];
    const parts: unknown[] = [];
    for (const t of tables) {
      parts.push((await svc.owner.query(`SELECT * FROM ${t} WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows);
    }
    return JSON.stringify(parts);
  }

  beforeAll(async () => {
    svc = await RunningService.start();
    ctx = { svc, a: await party(), b: await party() };
  });

  afterAll(() => svc.close());

  const served = servedRoutes([...API_CONTROLLERS, ...OPERATOR_CONTROLLERS]);

  // The control for the comparison itself: a change to any of B's rows shows.
  it("the snapshot sees a change to gym B's rows", async () => {
    const before = await snapshot(ctx.b.tenant.tenantId);
    await svc.owner.query('UPDATE credentials SET failed_attempts = failed_attempts + 1 WHERE tenant_id = $1', [ctx.b.tenant.tenantId]);
    expect(await snapshot(ctx.b.tenant.tenantId)).not.toBe(before);
    await svc.owner.query('UPDATE credentials SET failed_attempts = failed_attempts - 1 WHERE tenant_id = $1', [ctx.b.tenant.tenantId]);
  });

  it('every route the application serves has a cross-tenant case', () => {
    expect(served.filter((r) => !CASES[r])).toEqual([]);
  });

  it.each(served.filter((r) => CASES[r]))('%s', async (route) => {
    const before = await snapshot(ctx.b.tenant.tenantId);
    await CASES[route](ctx);
    expect(await snapshot(ctx.b.tenant.tenantId)).toBe(before);
  });

  for (const route of [...documented()].filter((r) => !served.includes(r)).sort()) {
    it.todo(`${route} - required the moment it is served`);
  }
});
