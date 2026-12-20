import { randomUUID } from 'node:crypto';
import { SignJWT, decodeJwt } from 'jose';
import { RunningService, TOKEN_ENDPOINT_URL, testClient } from '../support/service';

/**
 * 014 T016: the owner holds Scheduling's five codes; `scheduling` gets
 * tokens for exactly its scopes at People, Organization and Billing; `catalog`
 * gets `scheduling:activity-read` and nothing else new.
 */
const CODES = ['activities.write', 'sessions.write', 'sessions.read', 'sessions.read.own', 'bookings.write'];

describe('scheduling grants (014)', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  const token = async (caller: string, audience: string, scope = '') => {
    const c = testClient();
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: c.kid })
      .setIssuer(caller)
      .setSubject(caller)
      .setAudience(TOKEN_ENDPOINT_URL)
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(c.privateKey);
    const res = await svc.api('/internal/v1/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: assertion,
        audience,
        scope,
      }).toString(),
    });
    return { status: res.status, body: (await res.json()) as { access_token?: string; scope?: string; error?: string } };
  };

  it('the catalog has the five codes, and an owner session carries them', async () => {
    const all = await svc.w.catalog.all();
    expect(all).toEqual(expect.arrayContaining(CODES));
    const gym = await svc.activatedOwner();
    const { accessToken } = await svc.session(gym, gym.secret);
    expect(decodeJwt(accessToken).perms).toEqual(expect.arrayContaining(CODES));
  });

  it('scheduling gets exactly its scopes at People, Organization and Billing', async () => {
    const expected: Record<string, string[]> = {
      people: ['people:person-summary', 'people:person-summaries', 'people:staff-active', 'people:client-email-read'],
      organization: ['organization:tenant-identity', 'organization:branches-list'],
      billing: ['billing:booking-eligibility'],
    };
    for (const [audience, scopes] of Object.entries(expected)) {
      const res = await token('scheduling', audience);
      expect(res.status).toBe(200);
      expect(res.body.scope!.split(' ').sort()).toEqual([...scopes].sort());
      expect(decodeJwt(res.body.access_token!)).toMatchObject({ sub: 'scheduling', aud: audience, token_use: 'service' });
    }
  });

  it('scheduling is refused anything else', async () => {
    expect((await token('scheduling', 'people', 'people:client-email-set')).status).toBe(403);
    expect((await token('scheduling', 'catalog')).status).toBe(403);
    expect((await token('scheduling', 'auth')).status).toBe(403);
  });

  it('catalog gets scheduling:activity-read and nothing else new', async () => {
    const res = await token('catalog', 'scheduling');
    expect(res.status).toBe(200);
    expect(res.body.scope).toBe('scheduling:activity-read');
    expect((await token('catalog', 'people')).status).toBe(403);
    expect((await token('catalog', 'billing')).status).toBe(403);
  });
});
