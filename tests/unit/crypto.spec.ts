import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { SignJWT, UnsecuredJWT } from 'jose';
import { PasswordService } from '../../src/crypto/password.service';
import { newCapability, newRefreshToken, sha256, splitTenant } from '../../src/crypto/tokens';
import { OutboxCipher } from '../../src/crypto/outbox-cipher.service';
import { SigningKeys } from '../../src/crypto/signing-keys.service';
import { ISSUER, SessionTokens } from '../../src/crypto/session-token.service';
import { RefreshToken } from '../../src/common/sensitive/refresh-token';
import { Secret } from '../../src/common/sensitive/secret';

const pem = (bits: number) =>
  generateKeyPairSync('rsa', { modulusLength: bits }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

describe('crypto: password hashing (011 R-708)', () => {
  const secret = new Secret('correct horse battery staple');
  const passwords = new PasswordService();

  beforeAll(() => passwords.onModuleInit());

  it('round-trips and refuses a wrong secret', async () => {
    const stored = await passwords.hash(secret);
    expect(stored.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(stored).not.toContain(secret.reveal());
    await expect(passwords.verify(secret, stored)).resolves.toBe(true);
    await expect(passwords.verify(new Secret('correct horse battery stapler'), stored)).resolves.toBe(false);
  });

  it('a 128-character emoji secret round-trips, and changing only its last character is refused', async () => {
    const chars = [...'🏋️💪🔥🧗'.repeat(40)].slice(0, 128);
    expect(chars).toHaveLength(128);
    const long = new Secret(chars.join(''));
    const stored = await passwords.hash(long);
    await expect(passwords.verify(long, stored)).resolves.toBe(true);
    await expect(passwords.verify(new Secret([...chars.slice(0, 127), '🥇'].join('')), stored)).resolves.toBe(false);
  });

  it('refuses a malformed stored value without throwing', async () => {
    await expect(passwords.verify(secret, 'not-a-hash')).resolves.toBe(false);
    await expect(passwords.verify(secret, 'scrypt$17$8$1$AAAA$AAAA')).resolves.toBe(false);
  });

  it('the decoy never matches and costs within 20% of a real verification', async () => {
    const stored = await passwords.hash(secret);
    await expect(passwords.verifyDecoy(secret)).resolves.toBe(false);

    const time = async (f: () => Promise<unknown>) => {
      const samples: number[] = [];
      for (let i = 0; i < 7; i++) {
        const t = process.hrtime.bigint();
        await f();
        samples.push(Number(process.hrtime.bigint() - t));
      }
      return samples.sort((a, b) => a - b)[3];
    };
    const real = await time(() => passwords.verify(secret, stored));
    const decoy = await time(() => passwords.verifyDecoy(secret));
    expect(Math.abs(decoy - real) / real).toBeLessThan(0.2);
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
