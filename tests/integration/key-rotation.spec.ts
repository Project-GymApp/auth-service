import { generateKeyPairSync } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRemoteJWKSet, decodeProtectedHeader, decodeJwt, jwtVerify } from 'jose';
import { RunningService, urlOf } from '../support/service';

/**
 * Key rotation (FR-041, SC-018, research R-005): three configuration deploys,
 * no code, with one session live throughout and zero verification failures.
 *
 *   1. add the new key - published, not signing; wait the JWKS cache lifetime
 *   2. make it the signer;                        wait one access-token lifetime
 *   3. remove the old key
 *
 * Lifetimes are shrunk to seconds so the waits are real: the verifier caches
 * the JWKS for CACHE_MS (300 s in production) and tokens live TTL_S (600 s).
 */
const CACHE_MS = 1000;
const TTL_S = 2;

describe('key rotation', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start({ ACCESS_TOKEN_TTL_SECONDS: String(TTL_S) });
  });

  afterAll(() => svc.close());

  it('rotates with a session live throughout and no unexpired token ever failing', async () => {
    const jwksUrl = urlOf(svc.l.application, '/internal/v1/.well-known/jwks.json');
    // Another service's verifier: JWKS URL only, its own cache, never told about the rotation.
    const verifier = createRemoteJWKSet(new URL(jwksUrl), { cacheMaxAge: CACHE_MS });
    const owner = await svc.activatedOwner();

    const issued: string[] = [];
    const failures: string[] = [];
    const published = async () =>
      ((await (await fetch(jwksUrl)).json()) as { keys: Array<{ kid: string }> }).keys.map((k) => k.kid).sort();

    /** Every token issued so far that has not expired must verify. */
    async function verifyAllLive(step: string): Promise<void> {
      for (const token of issued) {
        if ((decodeJwt(token).exp ?? 0) * 1000 <= Date.now() + 100) continue;
        try {
          await jwtVerify(token, verifier, { algorithms: ['RS256'], issuer: 'virtue-auth' });
        } catch (err) {
          failures.push(`${step}: ${decodeProtectedHeader(token).kid} ${(err as { code?: string }).code}`);
        }
      }
    }

    let pair = await svc.session(owner, owner.secret);
    const renew = async () => {
      const res = await svc.refresh(pair.refreshToken);
      expect(res.status).toBe(200);
      pair = (await res.json()) as typeof pair;
      issued.push(pair.accessToken);
      return decodeProtectedHeader(pair.accessToken).kid;
    };
    issued.push(pair.accessToken);
    expect(await published()).toEqual(['k-1']);
    await verifyAllLive('start');

    // 1. Add k-2. Published, not signing.
    writeFileSync(
      join(svc.keysDir, 'k-2.pem'),
      generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    );
    await svc.restart();
    expect(await published()).toEqual(['k-1', 'k-2']);
    expect(await renew()).toBe('k-1');
    await verifyAllLive('step 1');
    await new Promise((r) => setTimeout(r, CACHE_MS + 100));

    // 2. k-2 signs. Tokens signed by k-1 still verify: k-1 is still published.
    await svc.restart({ AUTH_SIGNING_KID: 'k-2' });
    expect(await renew()).toBe('k-2');
    await verifyAllLive('step 2');
    await new Promise((r) => setTimeout(r, TTL_S * 1000 + 100));

    // 3. Remove k-1. Every token it signed has expired by now.
    unlinkSync(join(svc.keysDir, 'k-1.pem'));
    await svc.restart();
    expect(await published()).toEqual(['k-2']);
    expect(await renew()).toBe('k-2');
    await verifyAllLive('step 3');

    expect(failures).toEqual([]);
    // The control: the check above did verify tokens from both keys.
    expect(new Set(issued.map((t) => decodeProtectedHeader(t).kid))).toEqual(new Set(['k-1', 'k-2']));
  });
});
