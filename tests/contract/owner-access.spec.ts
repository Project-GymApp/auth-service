import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { expectConforms } from '../support/openapi';
import { RunningService, TOKEN_ENDPOINT_URL, testClient } from '../support/service';

/** Owner provisioning on a service token: the service-token form of provisioning step 4, against openapi/auth.yaml. */
const PATH = '/internal/v1/tenants/{tenantId}/owner';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

describe('contract: C32 owner access for sign-up', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });
  afterAll(() => svc.close());
  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  async function token(client = 'platform-subscription', audience = 'auth', scope = 'auth:owner-provision'): Promise<string> {
    const c = testClient();
    const iat = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: c.kid })
      .setIssuer(client)
      .setSubject(client)
      .setAudience(TOKEN_ENDPOINT_URL)
      .setJti(randomUUID())
      .setIssuedAt(iat)
      .setExpirationTime(iat + 60)
      .sign(c.privateKey);
    const res = await svc.api('/internal/v1/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: assertion,
        audience,
        scope,
      }).toString(),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { access_token: string }).access_token;
  }

  const put = (tenantId: string, bearer: string | undefined, body: unknown) =>
    svc.api(`/internal/v1/tenants/${tenantId}/owner`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });

  const bodyOf = (g: ReturnType<RunningService['gym']>) => ({ staffId: g.owner.staffId, email: g.owner.email, displayName: 'Ana Ruiz' });

  it('200 with the credential, role and expiry; no address; same again changes nothing', async () => {
    const gym = svc.gym();
    const bearer = await token();
    const res = await put(gym.tenant.tenantId, bearer, bodyOf(gym));
    expect(res.status).toBe(200);
    const first = (await expectConforms(res, 'put', PATH)) as Record<string, string>;
    expect(JSON.stringify(first)).not.toContain(gym.owner.email);

    const again = await put(gym.tenant.tenantId, bearer, bodyOf(gym));
    expect(again.status).toBe(200);
    const second = (await again.json()) as Record<string, string>;
    expect(second.credentialId).toBe(first.credentialId);
    expect(second.roleId).toBe(first.roleId);
  });

  it('401 with no token or garbage', async () => {
    const gym = svc.gym();
    expect((await put(gym.tenant.tenantId, undefined, bodyOf(gym))).status).toBe(401);
    expect((await put(gym.tenant.tenantId, 'not-a-token', bodyOf(gym))).status).toBe(401);
  });

  it('401 for a token of another audience', async () => {
    const gym = svc.gym();
    const other = await token('organization', 'people', 'people:staff-active');
    expect((await put(gym.tenant.tenantId, other, bodyOf(gym))).status).toBe(401);
  });

  it('404 for a tenant id that is not one, and for staff unknown to People', async () => {
    const gym = svc.gym();
    const bearer = await token();
    expect((await put('nope', bearer, bodyOf(gym))).status).toBe(404);
    expect((await put(gym.tenant.tenantId, bearer, { ...bodyOf(gym), staffId: randomUUID() })).status).toBe(404);
  });

  it('400 for a malformed body', async () => {
    const gym = svc.gym();
    const res = await put(gym.tenant.tenantId, await token(), { staffId: 'x' });
    expect(res.status).toBe(400);
    await expectConforms(res, 'put', PATH);
  });
});
