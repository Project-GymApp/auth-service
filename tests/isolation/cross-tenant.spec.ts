import { randomUUID } from 'node:crypto';
import { API_CONTROLLERS, OPERATOR_CONTROLLERS } from '../../src/app';
import { Secret } from '../../src/common/sensitive/secret';
import { issueCapability } from '../../src/secrets/capabilities';
import { TENANT_SCOPED } from '../support/db';
import { activeOperator, callConsole, enter } from '../support/operators';
import { documented, servedRoutes } from '../support/routes';
import { RunningService, type Gym } from '../support/service';

/**
 * Cross-tenant suite.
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
type Party = Gym & {
  secret: string;
  session: { accessToken: string; refreshToken: string };
  /** An ordinary role of this gym's, and an employee of this gym's with no grants yet. */
  roleId: string;
  employeeId: string;
  /** A client of this gym's who has been given portal access (013). */
  clientId: string;
};

interface Ctx {
  svc: RunningService;
  a: Party;
  b: Party;
}

/** Each case: the attempt against B, which must not succeed, then the control for A, which must. */
/** A client of A's with a password, signed in, who asks to move to B's client's address (013 US7). */
async function emailChangeOfA({ svc, a, b }: Ctx): Promise<string> {
  const person = svc.stubs.addClient(a.tenant.tenantId);
  const secret = 'client of A changing email';
  await svc.owner.query(
    'INSERT INTO credentials (tenant_id, user_id, client_id, client_access_given_at, password_hash) VALUES ($1, $2, $3, now(), $4)',
    [a.tenant.tenantId, person.userId, person.clientId, await svc.w.password.hash(new Secret(secret))],
  );
  const { accessToken } = await svc.session({ tenant: a.tenant, owner: person } as Gym, secret);
  const theirs = (await (await svc.authed(b.session.accessToken, `/api/v1/clients/${b.clientId}/portal-access`)).json()) as { state: string };
  expect(theirs.state).toBe('PENDING');
  const asked = await svc.authed(accessToken, '/api/v1/me/email-change', { method: 'POST', body: { newEmail: `moved-${person.clientId}@example.test` } });
  expect(asked.status).toBe(202);
  const link = (await svc.pendingDeliveries(a.tenant.tenantId)).filter((d) => d.type === 'EMAIL_CHANGE_CONFIRMATION').pop();
  return link!.capability!;
}

const CASES: Record<string, (ctx: Ctx) => Promise<void>> = {
  // The client comes from the session alone: A's client asking touches nothing of B's (the snapshot).
  'post /api/v1/me/email-change': async (ctx) => {
    await emailChangeOfA(ctx);
  },

  'post /api/v1/auth/email-change/confirm': async (ctx) => {
    const capability = await emailChangeOfA(ctx);
    const confirm = (tenantSlug: string) => ctx.svc.api('/api/v1/auth/email-change/confirm', { method: 'POST', body: { tenantSlug, capability } });
    // A's link under B's short code: the one neutral answer, and nothing in B.
    expect((await confirm(ctx.b.tenant.slug)).status).toBe(410);
    expect((await confirm(ctx.a.tenant.slug)).status).toBe(204);
  },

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
    const { capability } = await svc.w.db.run(t, async (em) => {
      const rows: { id: string }[] = await em.query('SELECT id FROM credentials WHERE staff_id = $1', [a.owner.staffId]);
      return issueCapability(em, t, rows[0].id, 'RECOVERY', 30 * 60_000);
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

  'post /api/v1/auth/recovery': async ({ svc, a, b }) => {
    // A's address under B's short code: the same 202, and nothing issued in B.
    expect((await svc.recover(a, a.owner.email, b.tenant.slug)).status).toBe(202);
    expect((await svc.recover(a)).status).toBe(202);
    expect((await svc.pendingDeliveries(a.tenant.tenantId)).some((d) => d.type === 'PASSWORD_RECOVERY')).toBe(true);
  },

  'post /api/v1/auth/secret/change': async ({ svc, a, b }) => {
    // A session changes only its own subject's secret; B's owner's address is refused.
    const body = (email: string, currentSecret: string, newSecret: string) => ({ currentSecret, newSecret, email });
    expect((await svc.changeSecret(a.session.accessToken, body(b.owner.email, a.secret, 'cross tenant attempt'))).status).toBe(401);
    // The control - and back again, so the other cases keep A's secret.
    expect((await svc.changeSecret(a.session.accessToken, body(a.owner.email, a.secret, 'a temporary secret for A'))).status).toBe(200);
    expect((await svc.changeSecret(a.session.accessToken, body(a.owner.email, 'a temporary secret for A', a.secret))).status).toBe(200);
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

  'put /internal/v1/tenants/{tenantId}/owner': async ({ svc, a, b }) => {
    // A gym's own session is no service token: refused for either gym, nothing written.
    for (const g of [a, b]) {
      const res = await svc.api(`/internal/v1/tenants/${b.tenant.tenantId}/owner`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${g.session.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ staffId: a.owner.staffId, email: a.owner.email, displayName: 'Ana' }),
      });
      expect(res.status).toBe(401);
    }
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

  'post /internal/v1/oauth/token': async ({ svc, a, b }) => {
    // Not tenant-scoped: a caller is a service, never a gym. No gym's session
    // reaches it as one - each is refused alike, and nothing of a gym is returned.
    for (const g of [a, b]) {
      const res = await svc.api('/internal/v1/oauth/token', {
        method: 'POST',
        headers: { authorization: `Bearer ${g.session.accessToken}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: `grant_type=client_credentials&client_assertion_type=${encodeURIComponent('urn:ietf:params:oauth:client-assertion-type:jwt-bearer')}&client_assertion=${g.session.accessToken}&audience=people`,
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'invalid_client' });
    }
  },

  'get /api/v1/permissions': async ({ svc, a, b }) => {
    // Platform-global: the same answer to every gym.
    const as = async (p: Party) => (await svc.authed(p.session.accessToken, '/api/v1/permissions')).text();
    expect(await as(a)).toBe(await as(b));
  },

  'get /api/v1/roles': async ({ svc, a, b }) => {
    const res = await svc.authed(a.session.accessToken, '/api/v1/roles?limit=200');
    expect(res.status).toBe(200);
    const ids = ((await res.json()) as { items: Array<{ roleId: string }> }).items.map((r) => r.roleId);
    expect(ids).not.toContain(b.roleId);
    expect(ids).toContain(a.roleId);
  },

  'post /api/v1/roles': async ({ svc, a, b }) => {
    // B's role name, taken in B, is free in A - and creating it touches nothing of B's.
    const bName = ((await (await svc.authed(b.session.accessToken, `/api/v1/roles/${b.roleId}`)).json()) as { name: string }).name;
    const res = await svc.authed(a.session.accessToken, '/api/v1/roles', { method: 'POST', body: { name: bName, permissions: [] } });
    expect(res.status).toBe(201);
  },

  'get /api/v1/roles/{roleId}': async ({ svc, a, b }) => {
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${b.roleId}`)).status).toBe(404);
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}`)).status).toBe(200);
  },

  'patch /api/v1/roles/{roleId}': async ({ svc, a, b }) => {
    const body = { description: 'changed by gym A' };
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${b.roleId}`, { method: 'PATCH', body })).status).toBe(404);
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}`, { method: 'PATCH', body })).status).toBe(200);
  },

  'put /api/v1/roles/{roleId}/permissions': async ({ svc, a, b }) => {
    const body = { permissions: ['roles.write'] };
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${b.roleId}/permissions`, { method: 'PUT', body })).status).toBe(404);
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}/permissions`, { method: 'PUT', body })).status).toBe(200);
  },

  'post /api/v1/roles/{roleId}/deactivate': async ({ svc, a, b }) => {
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${b.roleId}/deactivate`, { method: 'POST' })).status).toBe(404);
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}/deactivate`, { method: 'POST' })).status).toBe(200);
    await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}/reactivate`, { method: 'POST' });
  },

  'post /api/v1/roles/{roleId}/reactivate': async ({ svc, a, b }) => {
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${b.roleId}/reactivate`, { method: 'POST' })).status).toBe(404);
    expect((await svc.authed(a.session.accessToken, `/api/v1/roles/${a.roleId}/reactivate`, { method: 'POST' })).status).toBe(200);
  },

  'get /api/v1/staff/{staffId}/authorization': async ({ svc, a, b }) => {
    // B's employee holds a role and a grant in B; from A they do not exist.
    expect((await svc.authed(a.session.accessToken, `/api/v1/staff/${b.employeeId}/authorization`)).status).toBe(404);
    const own = await svc.authed(a.session.accessToken, `/api/v1/staff/${a.employeeId}/authorization`);
    expect(own.status).toBe(200);
  },

  'post /api/v1/staff/{staffId}/access': async ({ svc, a, b }) => {
    const emailOf = (staffId: string) => svc.stubs.persons.find((p) => p.staffId === staffId)!.email;
    const give = (staffId: string) =>
      svc
        .authed(a.session.accessToken, `/api/v1/staff/${staffId}/access`, { method: 'POST', body: { email: emailOf(staffId), displayName: 'Ana' } })
        .then((r) => r.status);
    expect(await give(b.employeeId)).toBe(404); // B's employee, with B's own address
    expect(await give(a.employeeId)).toBe(202);
  },

  'get /api/v1/clients/{clientId}/portal-access': async ({ svc, a, b }) => {
    const theirs = svc.stubs.addClient(b.tenant.tenantId).clientId!;
    expect((await svc.authed(a.session.accessToken, `/api/v1/clients/${theirs}/portal-access`)).status).toBe(404);
    const own = svc.stubs.addClient(a.tenant.tenantId).clientId!;
    expect((await svc.authed(a.session.accessToken, `/api/v1/clients/${own}/portal-access`)).status).toBe(200);
  },

  'post /api/v1/clients/{clientId}/portal-access': async ({ svc, a, b }) => {
    const give = (clientId: string) => svc.authed(a.session.accessToken, `/api/v1/clients/${clientId}/portal-access`, { method: 'POST' }).then((r) => r.status);
    expect(await give(svc.stubs.addClient(b.tenant.tenantId).clientId!)).toBe(404);
    expect(await give(svc.stubs.addClient(a.tenant.tenantId).clientId!)).toBe(202);
  },

  'delete /api/v1/clients/{clientId}/portal-access': async ({ svc, a, b }) => {
    const path = (clientId: string) => `/api/v1/clients/${clientId}/portal-access`;
    // B's client with access: A's withdrawal answers the same 204 and reaches nothing in B (the snapshot).
    expect((await svc.authed(a.session.accessToken, path(b.clientId), { method: 'DELETE' })).status).toBe(204);
    const own = svc.stubs.addClient(a.tenant.tenantId).clientId!;
    expect((await svc.authed(a.session.accessToken, path(own), { method: 'POST' })).status).toBe(202);
    expect((await svc.authed(a.session.accessToken, path(own), { method: 'DELETE' })).status).toBe(204);
    expect(((await (await svc.authed(a.session.accessToken, path(own))).json()) as { state: string }).state).toBe('NONE');
  },

  'put /api/v1/staff/{staffId}/roles/{roleId}': async ({ svc, a, b }) => {
    const put = (staffId: string, roleId: string) =>
      svc.authed(a.session.accessToken, `/api/v1/staff/${staffId}/roles/${roleId}`, { method: 'PUT' }).then((r) => r.status);
    expect(await put(a.employeeId, b.roleId)).toBe(404); // B's role
    expect(await put(b.employeeId, a.roleId)).toBe(404); // B's employee
    expect(await put(a.employeeId, a.roleId)).toBe(204);
  },

  'delete /api/v1/staff/{staffId}/roles/{roleId}': async ({ svc, a, b }) => {
    const del = (staffId: string, roleId: string) =>
      svc.authed(a.session.accessToken, `/api/v1/staff/${staffId}/roles/${roleId}`, { method: 'DELETE' }).then((r) => r.status);
    expect(await del(b.employeeId, b.roleId)).toBe(404); // B's role is not found in A
    expect(await del(b.employeeId, a.roleId)).toBe(204); // nothing held in A; B's assignment untouched
    expect(await del(a.employeeId, a.roleId)).toBe(204);
  },

  'put /api/v1/staff/{staffId}/permissions/{code}': async ({ svc, a, b }) => {
    const put = (staffId: string) =>
      svc.authed(a.session.accessToken, `/api/v1/staff/${staffId}/permissions/clients.update`, { method: 'PUT' }).then((r) => r.status);
    expect(await put(b.employeeId)).toBe(404);
    expect(await put(a.employeeId)).toBe(204);
  },

  'delete /api/v1/staff/{staffId}/permissions/{code}': async ({ svc, a, b }) => {
    // B's employee holds clients.read directly in B; A cannot reach it.
    const del = (staffId: string) =>
      svc.authed(a.session.accessToken, `/api/v1/staff/${staffId}/permissions/clients.read`, { method: 'DELETE' }).then((r) => r.status);
    expect(await del(b.employeeId)).toBe(204);
    expect(await del(a.employeeId)).toBe(204);
  },
};

/**
 * The operators' entrance (015) belongs to no gym: A's session, with B's owner's own email and secret, opens
 * nothing of it. The control is an operator, for whom it opens.
 */
const OPERATOR_ENTRANCE: Record<string, (b: Party) => { status: number; body?: unknown }> = {
  'post /operator/v1/access/enrolment': () => ({ status: 410, body: { link: 'a'.repeat(43) } }),
  'post /operator/v1/access': (b) => ({ status: 410, body: { link: 'a'.repeat(43), password: b.secret, code: '123456' } }),
  'post /operator/v1/session': (b) => ({ status: 401, body: { email: b.owner.email, password: b.secret, code: '123456' } }),
  'post /operator/v1/session/renew': (b) => ({ status: 401, body: { sessionToken: b.session.refreshToken } }),
  // One answer for any address; no message goes to B's owner (the snapshot covers the outbox).
  'post /operator/v1/recovery': (b) => ({ status: 202, body: { email: b.owner.email } }),
  'post /operator/v1/recovery/redeem': (b) => ({ status: 410, body: { link: 'a'.repeat(43), password: b.secret } }),
  'get /operator/v1/me': () => ({ status: 401 }),
  'post /operator/v1/me/password': (b) => ({ status: 401, body: { currentPassword: b.secret, newPassword: 'another secret for the test' } }),
  'get /operator/v1/operators': () => ({ status: 401 }),
  'post /operator/v1/operators': (b) => ({ status: 401, body: { name: 'Sofía', email: b.owner.email } }),
  'get /operator/v1/operators/{operatorId}': () => ({ status: 401 }),
  'post /operator/v1/operators/{operatorId}/restart': () => ({ status: 401 }),
  'post /operator/v1/operators/{operatorId}/deactivate': () => ({ status: 401 }),
  // Ending answers alike whatever the token; B's session goes on (the snapshot).
  'post /operator/v1/session/end': (b) => ({ status: 204, body: { sessionToken: b.session.refreshToken } }),
};

for (const [route, attempt] of Object.entries(OPERATOR_ENTRANCE)) {
  CASES[route] = async ({ svc, a, b }) => {
    const [method, path] = route.split(' ');
    const { status, body } = attempt(b);
    const headers = { authorization: `Bearer ${a.session.accessToken}` };
    const res = await callConsole(svc, path.replace('/operator/v1', '').replace('{operatorId}', randomUUID()), { method: method.toUpperCase(), body, headers });
    expect(res.status).toBe(status);
    expect((await enter(svc, await activeOperator(svc))).accessToken).toBeTruthy();
  };
}

/** The same token, with another gym's id where its tenant prefix goes. */
function withTenantPrefix(token: string, tenantId: string): string {
  const bytes = Buffer.from(token, 'base64url');
  Buffer.from(tenantId.replace(/-/g, ''), 'hex').copy(bytes, 0);
  return bytes.toString('base64url');
}

describe('isolation: cross-tenant', () => {
  let svc: RunningService;
  let ctx: Ctx;

  /** A gym with an owner session, an ordinary role, and an employee who holds it and one direct grant. */
  async function party(): Promise<Party> {
    const g = await svc.activatedOwner();
    const session = await svc.session(g, g.secret);
    const res = await svc.authed(session.accessToken, '/api/v1/roles', {
      method: 'POST',
      body: { name: `Recepción ${g.tenant.slug}`, permissions: ['clients.read'] },
    });
    const roleId = ((await res.json()) as { roleId: string }).roleId;
    const employeeId = svc.stubs.addStaff(g.tenant.tenantId).staffId!;
    await svc.authed(session.accessToken, `/api/v1/staff/${employeeId}/roles/${roleId}`, { method: 'PUT' });
    await svc.authed(session.accessToken, `/api/v1/staff/${employeeId}/permissions/clients.read`, { method: 'PUT' });
    const clientId = svc.stubs.addClient(g.tenant.tenantId).clientId!;
    await svc.authed(session.accessToken, `/api/v1/clients/${clientId}/portal-access`, { method: 'POST' });
    return { ...g, session, roleId, employeeId, clientId };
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
