import { randomUUID } from 'node:crypto';
import { RunningService, type Gym } from '../support/service';

/**
 * 013 US6 (FR-006, FR-012): the gym's owner, made a client of their own gym,
 * keeps one password, is told of the new profile with no link, and chooses at
 * every sign-in. Each session is one profile for its whole life: renewal never
 * turns one into the other.
 */
describe('profile choice (013 US6)', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
  const signIn = (profile?: string) =>
    svc.api('/api/v1/auth/sign-in', {
      method: 'POST',
      body: { tenantSlug: owner.tenant.slug, email: owner.owner.email, password: owner.secret, ...(profile ? { profile } : {}) },
    });

  it('the owner made a client: told with no link, asked at sign-in, and each session stays what it was chosen as', async () => {
    const staffToken = await svc.token(owner, ['clients.read', 'client_access.write']);
    owner.owner.clientId = randomUUID();
    owner.owner.clientStatus = 'ACTIVE';
    expect((await svc.authed(staffToken, `/api/v1/clients/${owner.owner.clientId}/portal-access`, { method: 'POST' })).status).toBe(202);

    const told = (await svc.pendingDeliveries(owner.tenant.tenantId)).filter((d) => d.to === owner.owner.email && d.type.startsWith('CLIENT_'));
    expect(told.map((d) => d.type)).toEqual(['CLIENT_PROFILE_ADDED']);
    expect(told[0].capability).toBeUndefined();

    expect((await signIn()).status).toBe(409);

    for (const profile of ['STAFF', 'CLIENT'] as const) {
      let pair = (await (await signIn(profile)).json()) as { accessToken: string; refreshToken: string };
      for (let i = 0; i < 2; i++) {
        const renewed = await svc.refresh(pair.refreshToken);
        expect(renewed.status).toBe(200);
        pair = (await renewed.json()) as typeof pair;
        const claims = claimsOf(pair.accessToken);
        expect(profile === 'STAFF' ? [claims.staff, claims.client] : [claims.client, claims.staff]).toEqual([
          profile === 'STAFF' ? owner.owner.staffId : owner.owner.clientId,
          undefined,
        ]);
      }
      // The renewed client session is still refused on staff routes; the staff one still reads them.
      expect((await svc.authed(pair.accessToken, '/api/v1/permissions')).status).toBe(profile === 'STAFF' ? 200 : 401);
    }
  });
});
