import { randomUUID } from 'node:crypto';
import { Secret } from '../../src/common/sensitive/secret';
import { RunningService, type Gym } from '../support/service';
import { servedRoutes } from '../support/routes';

/**
 * 013 R-902: a client session is refused with 401 - as if unauthenticated -
 * on every route that takes a staff session, the permission catalogue
 * included. Password change takes either session (US4). Checked against the served routes, so a staff
 * route added later is covered without editing this file.
 */
describe('contract: client sessions stop at the staff boundary (013 R-902)', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  it('every staff route answers 401 to a client session', async () => {
    const person = svc.stubs.addClient(owner.tenant.tenantId);
    const secret = `client secret ${randomUUID()}`;
    await svc.owner.query(
      `INSERT INTO credentials (tenant_id, user_id, client_id, client_access_given_at, password_hash)
       VALUES ($1, $2, $3, now(), $4)`,
      [owner.tenant.tenantId, person.userId, person.clientId, await svc.w.password.hash(new Secret(secret))],
    );
    const signedIn = await svc.api('/api/v1/auth/sign-in', {
      method: 'POST',
      body: { tenantSlug: owner.tenant.slug, email: person.email, password: secret },
    });
    expect(signedIn.status).toBe(200);
    const { accessToken } = (await signedIn.json()) as { accessToken: string };

    const { API_CONTROLLERS } = await import('../../src/app');
    const staffRoutes = servedRoutes(API_CONTROLLERS).filter(
      (r) => r.includes('/api/v1/') && !r.includes('/api/v1/auth/') && !r.includes('/api/v1/me/'),
    );
    expect(staffRoutes.length).toBeGreaterThan(10);
    for (const route of staffRoutes) {
      const [method, path] = route.split(' ');
      const res = await svc.authed(accessToken, path.replace(/\{[^}]+\}/g, randomUUID()), { method: method.toUpperCase(), ...(method === 'get' ? {} : { body: {} }) });
      expect(`${route} ${res.status}`).toBe(`${route} 401`);
    }
  });
});
