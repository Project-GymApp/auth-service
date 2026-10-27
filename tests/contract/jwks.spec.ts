import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type JWK, importJWK, jwtVerify } from 'jose';
import { RunningService, urlOf } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * C13 against openapi/auth.yaml (FR-031, FR-065, research R-005): every key
 * present is published, cacheable for five minutes, and nothing private.
 */
const PATH = '/internal/v1/.well-known/jwks.json';
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

describe('contract: JWKS', () => {
  let svc: RunningService;

  beforeAll(async () => {
    // A second key, present but not signing: the first step of a rotation.
    svc = await RunningService.start({}, (dir) => {
      const pem = generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
      writeFileSync(join(dir, 'k-2.pem'), pem);
    });
  });

  afterAll(() => svc.close());

  it('publishes every key present in the C13 shape, cacheable for 300 s, with no session needed', async () => {
    const res = await svc.api(PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('max-age=300');
    const { keys } = (await expectConforms(res, 'get', PATH)) as { keys: Array<Record<string, string>> };
    expect(keys.map((k) => k.kid).sort()).toEqual(['k-1', 'k-2']);
    for (const k of keys) {
      expect(Object.keys(k).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
      expect(k).toMatchObject({ kty: 'RSA', e: 'AQAB', use: 'sig', alg: 'RS256' });
      expect(Buffer.from(k.n, 'base64url').length * 8).toBeGreaterThanOrEqual(3072);
      for (const m of PRIVATE_MEMBERS) expect(k).not.toHaveProperty(m);
    }
  });

  it('the published key verifies a session this service issued', async () => {
    const owner = await svc.activatedOwner();
    const { accessToken } = await svc.session(owner, owner.secret);
    const { keys } = (await (await svc.api(PATH)).json()) as { keys: Array<Record<string, string>> };
    const signer = keys.find((k) => k.kid === 'k-1')! as unknown as JWK;
    const { payload } = await jwtVerify(accessToken, await importJWK(signer, 'RS256'), {
      algorithms: ['RS256'],
      issuer: 'virtue-auth',
    });
    expect(payload.tenant).toBe(owner.tenant.tenantId);
  });

  it('is served on the application port only', async () => {
    expect((await fetch(urlOf(svc.l.operator, PATH))).status).toBe(404);
    expect((await fetch(urlOf(svc.l.management, PATH))).status).toBe(404);
  });
});
