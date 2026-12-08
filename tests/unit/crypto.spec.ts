import { generateKeyPairSync, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { SignJWT, UnsecuredJWT } from 'jose';
import { DUMMY_HASH, hashSecret, needsRehash, verifyDummy, verifySecret } from '../../src/crypto/password';
import { newCapability, newRefreshToken, sha256, splitTenant } from '../../src/crypto/tokens';
import { OutboxCipher } from '../../src/crypto/outbox-cipher.service';
import { SigningKeys } from '../../src/crypto/signing-keys.service';
import { ISSUER, SessionTokens } from '../../src/crypto/session-token.service';
import { RefreshToken, Secret } from '../../src/common/sensitive';

const pem = (bits: number) =>
  generateKeyPairSync('rsa', { modulusLength: bits }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

describe('crypto: password hashing (R-004)', () => {
  const secret = new Secret('correct horse battery staple');

  it('round-trips and refuses a wrong secret', async () => {
    const stored = await hashSecret(secret);
    expect(stored).toMatch(/^scrypt\$17\$8\$1\$/);
    expect(stored).not.toContain(secret.reveal());
    await expect(verifySecret(secret, stored)).resolves.toBe(true);
    await expect(verifySecret(new Secret('correct horse battery stapler'), stored)).resolves.toBe(false);
  });

  it('verifies a hash made with older parameters, and asks for a rehash', async () => {
    const salt = randomBytes(16);
    const key = scryptSync(secret.reveal(), salt, 32, { N: 2 ** 14, r: 8, p: 1 });
    const old = `scrypt$14$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
    await expect(verifySecret(secret, old)).resolves.toBe(true);
    expect(needsRehash(old)).toBe(true);
    expect(needsRehash(await hashSecret(secret))).toBe(false);
  });

  it('refuses a malformed or absurd stored value without throwing', async () => {
    await expect(verifySecret(secret, 'not-a-hash')).resolves.toBe(false);
    await expect(verifySecret(secret, 'scrypt$30$8$1$AAAA$AAAA')).resolves.toBe(false);
  });

  it('the dummy never matches and costs within 20% of a real verification', async () => {
    const stored = await hashSecret(secret);
    await expect(verifyDummy(secret)).resolves.toBe(false);
    expect(needsRehash(DUMMY_HASH)).toBe(false);

    const time = async (f: () => Promise<unknown>) => {
      const samples: number[] = [];
      for (let i = 0; i < 7; i++) {
        const t = process.hrtime.bigint();
        await f();
        samples.push(Number(process.hrtime.bigint() - t));
      }
      return samples.sort((a, b) => a - b)[3];
    };
    const real = await time(() => verifySecret(secret, stored));
    const dummy = await time(() => verifyDummy(secret));
    expect(Math.abs(dummy - real) / real).toBeLessThan(0.2);
  });
});

describe('crypto: opaque tokens (R-003)', () => {
  it('a refresh token carries its tenant, and only ours parse', () => {
    const tenant = randomUUID();
    const token = newRefreshToken(tenant);
    expect(splitTenant(token)).toBe(tenant);
    expect(Buffer.from(token.reveal(), 'base64url')).toHaveLength(48);
    expect(splitTenant(new RefreshToken('short'))).toBeUndefined();
    expect(splitTenant(new RefreshToken('a'.repeat(64) + '!'))).toBeUndefined();
    expect(splitTenant(new RefreshToken(randomBytes(47).toString('base64url')))).toBeUndefined();
  });

  it('capabilities are 32 random bytes and stored as SHA-256', () => {
    const a = newCapability();
    expect(Buffer.from(a.reveal(), 'base64url')).toHaveLength(32);
    expect(newCapability().reveal()).not.toBe(a.reveal());
    expect(sha256(a)).toHaveLength(32);
  });
});

describe('crypto: outbox cipher (R-009)', () => {
  const cipher = new OutboxCipher(randomBytes(32).toString('base64'));
  const id = randomUUID();
  const body = JSON.stringify({ to: 'ana@example.test', capability: 'abc' });

  it('round-trips without the plaintext in any stored field', () => {
    const sealed = cipher.seal(body, id);
    expect(sealed.iv).toHaveLength(12);
    expect(Buffer.concat([sealed.ciphertext, sealed.iv, sealed.authTag]).toString('latin1')).not.toContain('ana@');
    expect(cipher.open(sealed, id)).toBe(body);
    expect(cipher.seal(body, id).iv.equals(sealed.iv)).toBe(false);
  });

  it('detects tampering with ciphertext, tag, row id or key', () => {
    const sealed = cipher.seal(body, id);
    const flipped = Buffer.from(sealed.ciphertext);
    flipped[0] ^= 1;
    expect(() => cipher.open({ ...sealed, ciphertext: flipped }, id)).toThrow();
    expect(() => cipher.open({ ...sealed, authTag: randomBytes(16) }, id)).toThrow();
    expect(() => cipher.open(sealed, randomUUID())).toThrow();
    expect(() => new OutboxCipher(randomBytes(32).toString('base64')).open(sealed, id)).toThrow();
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new OutboxCipher(randomBytes(16).toString('base64'))).toThrow();
  });
});

describe('crypto: session tokens (R-005, tokens.md)', () => {
  const signerPem = pem(3072);
  const keys = SigningKeys.fromPems({ 'k-1': signerPem }, 'k-1');
  const tokens = new SessionTokens(keys, 600);
  const claims = { tenantId: randomUUID(), userId: randomUUID(), staffId: randomUUID(), perms: ['clients.read'] };

  it('round-trips exactly the tokens.md claims', async () => {
    const jwt = await tokens.issue(claims);
    const [header, payload] = jwt.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    expect(header).toEqual({ alg: 'RS256', kid: 'k-1', typ: 'JWT' });
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'iss', 'jti', 'perms', 'staff', 'sub', 'tenant']);
    expect(payload.exp - payload.iat).toBe(600);
    expect(payload.iss).toBe(ISSUER);
    await expect(tokens.verify(jwt)).resolves.toMatchObject(claims);
  });

  it('refuses alg: none', async () => {
    const unsigned = new UnsecuredJWT({ tenant: claims.tenantId, staff: claims.staffId, perms: [] })
      .setIssuer(ISSUER)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .setJti('x')
      .encode();
    await expect(tokens.verify(unsigned)).rejects.toThrow();
  });

  it('refuses HS256 keyed with the public key (algorithm confusion)', async () => {
    const publicPem = keys.signer.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const forged = await new SignJWT({ tenant: claims.tenantId, staff: claims.staffId, perms: ['roles.write'] })
      .setProtectedHeader({ alg: 'HS256', kid: 'k-1' })
      .setIssuer(ISSUER)
      .setSubject(claims.userId)
      .setIssuedAt()
      .setExpirationTime('10m')
      .setJti('x')
      .sign(new TextEncoder().encode(publicPem));
    await expect(tokens.verify(forged)).rejects.toThrow();
  });

  it('refuses a token signed by a key it does not hold, and an expired one', async () => {
    const other = new SessionTokens(SigningKeys.fromPems({ 'k-1': pem(3072) }, 'k-1'), 600);
    await expect(tokens.verify(await other.issue(claims))).rejects.toThrow();
    const expired = new SessionTokens(keys, 1);
    const jwt = await expired.issue(claims);
    await new Promise((r) => setTimeout(r, 2100));
    await expect(tokens.verify(jwt)).rejects.toThrow();
  });

  it('refuses at load any key under 3072 bits, or not RSA', () => {
    expect(() => SigningKeys.fromPems({ small: pem(2048) }, 'small')).toThrow(/3072/);
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    expect(() => SigningKeys.fromPems({ ec: ec.toString() }, 'ec')).toThrow(/RSA/);
    expect(() => SigningKeys.fromPems({ 'k-1': signerPem }, 'absent')).toThrow(/not found/);
  });

  it('publishes every key in the JWKS in the C13 shape', async () => {
    const two = SigningKeys.fromPems({ 'k-1': signerPem, 'k-2': pem(3072) }, 'k-2');
    const { keys: published } = await two.jwks();
    expect(published.map((k) => k.kid)).toEqual(['k-1', 'k-2']);
    for (const k of published) {
      expect(Object.keys(k).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
      expect(k).toMatchObject({ kty: 'RSA', e: 'AQAB', use: 'sig', alg: 'RS256' });
    }
  });
});
