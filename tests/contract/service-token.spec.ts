import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { type JWTPayload, SignJWT, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { expectConforms } from '../support/openapi';
import { RunningService, TOKEN_ENDPOINT_URL, testClient } from '../support/service';

/**
 * Service credentials against this service.
 *
 * The token endpoint issues exactly what the grants table gives a caller and
 * refuses everything else; a service token and a session never stand in for
 * each other; and this service's own calls to People and Organization carry a
 * token - which the stubs require, so every other suite proves it too.
 */
const PATH = '/internal/v1/oauth/token';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

interface AssertionOptions {
  iss?: string;
  aud?: string;
  jti?: string;
  iat?: number;
  exp?: number;
  key?: Parameters<SignJWT['sign']>[0];
}

function assertion(o: AssertionOptions = {}): Promise<string> {
  const c = testClient();
  const iat = o.iat ?? Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: c.kid })
    .setIssuer(o.iss ?? c.id)
    .setSubject(o.iss ?? c.id)
    .setAudience(o.aud ?? TOKEN_ENDPOINT_URL)
    .setJti(o.jti ?? randomUUID())
    .setIssuedAt(iat)
    .setExpirationTime(o.exp ?? iat + 60)
    .sign(o.key ?? c.privateKey);
}

describe('contract: service tokens (001 C21)', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  const request = async (fields: Record<string, string>) =>
    svc.api(PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });

  const tokenRequest = async (over: Record<string, string> = {}, a?: string) =>
    request({
      grant_type: 'client_credentials',
      client_assertion_type: ASSERTION_TYPE,
      client_assertion: a ?? (await assertion()),
      audience: 'people',
      scope: 'people:staff-active',
      ...over,
    });

  const verify = async (token: string): Promise<JWTPayload> =>
    (await jwtVerify(token, (h) => svc.w.keys.publicKey(h.kid!)!, { algorithms: ['RS256'], issuer: 'virtue-auth' })).payload;

  describe('issuing', () => {
    it('gives a table row its token: five minutes, one audience, its scopes, no tenant, never cached', async () => {
      const res = await tokenRequest();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await expectConforms(res, 'post', PATH)) as { access_token: string; expires_in: number; scope: string };
      expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 300, scope: 'people:staff-active' });

      expect(decodeProtectedHeader(body.access_token)).toMatchObject({ alg: 'RS256', typ: 'svc+jwt' });
      const claims = await verify(body.access_token);
      expect(claims).toMatchObject({ sub: 'organization', aud: 'people', scope: 'people:staff-active', token_use: 'service' });
      expect(claims.exp! - claims.iat!).toBe(300);
      expect(claims.jti).toBeTruthy();
      for (const absent of ['tenant', 'staff', 'perms']) expect(claims).not.toHaveProperty(absent);
    });

    it('with no scope, gives every scope the table holds for that caller and audience', async () => {
      const res = await tokenRequest({ scope: '' });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { scope: string }).scope).toBe('people:staff-active');
    });
  });

  describe('refusals', () => {
    const refused = async (res: Response, status: number, error: string) => {
      expect({ status: res.status, body: await res.json() }).toEqual({ status, body: { error } });
    };

    it('an unknown caller', async () => {
      await refused(await tokenRequest({}, await assertion({ iss: 'billing' })), 401, 'invalid_client');
    });

    it('a bad signature - another key, same kid', async () => {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
      await refused(await tokenRequest({}, await assertion({ key: privateKey })), 401, 'invalid_client');
    });

    it('an expired assertion', async () => {
      const iat = Math.floor(Date.now() / 1000) - 600;
      await refused(await tokenRequest({}, await assertion({ iat, exp: iat + 60 })), 401, 'invalid_client');
    });

    it('an assertion living longer than 60 seconds', async () => {
      const iat = Math.floor(Date.now() / 1000);
      await refused(await tokenRequest({}, await assertion({ iat, exp: iat + 61 })), 401, 'invalid_client');
    });

    it('an assertion for another audience than this endpoint', async () => {
      await refused(await tokenRequest({}, await assertion({ aud: 'http://elsewhere/token' })), 401, 'invalid_client');
    });

    it('a replayed assertion', async () => {
      const once = await assertion();
      expect((await tokenRequest({}, once)).status).toBe(200);
      await refused(await tokenRequest({}, once), 401, 'invalid_client');
    });

    it('an oversized jti, refused as invalid_client rather than failing the store', async () => {
      await refused(await tokenRequest({}, await assertion({ jti: 'x'.repeat(300) })), 401, 'invalid_client');
    });

    it('an audience the table does not give this caller', async () => {
      await refused(await tokenRequest({ audience: 'organization', scope: '' }), 403, 'invalid_scope');
    });

    it('a scope the table does not give this caller there', async () => {
      await refused(await tokenRequest({ scope: 'people:resolve-login' }), 403, 'invalid_scope');
      await refused(await tokenRequest({ scope: 'people:staff-active people:resolve-login' }), 403, 'invalid_scope');
    });

    it('another grant type, and a malformed request', async () => {
      await refused(await tokenRequest({ grant_type: 'password' }), 400, 'unsupported_grant_type');
      await refused(await request({ grant_type: 'client_credentials', audience: 'people' }), 400, 'invalid_request');
    });
  });

  describe('a session and a service token never stand in for each other (FR-104)', () => {
    it('a service token on /api/v1 is refused', async () => {
      const res = await tokenRequest();
      const { access_token } = (await res.json()) as { access_token: string };
      const api = await svc.authed(access_token, '/api/v1/permissions');
      expect(api.status).toBe(401);
    });

    it('a staff session offered as a client assertion is refused', async () => {
      const g = await svc.activatedOwner();
      const { accessToken } = await svc.session(g, g.secret);
      await refused401(await tokenRequest({}, accessToken));
    });

    const refused401 = async (res: Response) => expect({ status: res.status, body: await res.json() }).toEqual({ status: 401, body: { error: 'invalid_client' } });
  });

  describe('presenting (FR-105)', () => {
    it('every call to People and Organization carries a token for that service and its contracts, reused while fresh', async () => {
      svc.stubs.requests.length = 0;
      const g = await svc.activatedOwner();
      await svc.session(g, g.secret);
      await svc.session(g, g.secret);

      const calls = svc.stubs.requests;
      expect(calls.length).toBeGreaterThan(0);
      for (const service of ['people', 'organization'] as const) {
        const mine = calls.filter((c) => c.service === service);
        expect(mine.length).toBeGreaterThan(1);
        const bearers = new Set(mine.map((c) => /^Bearer (.+)$/.exec(String(c.headers.authorization))?.[1]));
        // One token, reused - minted in-process, not once per call.
        expect(bearers.size).toBe(1);
        const [token] = [...bearers] as string[];
        expect(decodeProtectedHeader(token).typ).toBe('svc+jwt');
        expect(decodeJwt(token)).toMatchObject({ sub: 'auth', aud: service, token_use: 'service' });
      }
      expect(decodeJwt(/^Bearer (.+)$/.exec(String(calls.find((c) => c.service === 'people')!.headers.authorization))![1]).scope).toBe(
        'people:resolve-login people:staff-active people:client-email-read people:client-email-set',
      );
    });

    it('a provider refusing the token fails the call closed, as a provider that is down would', async () => {
      const g = await svc.activatedOwner();
      const keys = svc.stubs.publicKey;
      svc.stubs.publicKey = () => undefined; // People and Organization now recognise no key
      try {
        expect((await svc.signIn(g, g.secret)).status).toBe(401);
      } finally {
        svc.stubs.publicKey = keys;
      }
      expect((await svc.signIn(g, g.secret)).status).toBe(200);
    });
  });
});
