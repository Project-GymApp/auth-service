import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { exportJWK, type JWK } from 'jose';

/**
 * Signing keys (research R-005): every `<kid>.pem` in AUTH_SIGNING_KEYS_DIR is
 * loaded and published; AUTH_SIGNING_KID names the one that signs.
 *
 * Rotation is three configuration deploys and no code: add a key (published,
 * not signing), make it the signer, remove the old one.
 *
 * Start fails - loudly, naming the file, never its content - on a signer that
 * is absent, a key that is not RSA, or one under 3072 bits.
 */
export const MIN_MODULUS_BITS = 3072;
const KID = /^[A-Za-z0-9._-]+$/;

export interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

export class SigningKeys {
  private constructor(
    private readonly keys: ReadonlyMap<string, SigningKey>,
    readonly signer: SigningKey,
  ) {}

  static load(dir: string, signingKid: string): SigningKeys {
    const keys = new Map<string, SigningKey>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.pem')).sort()) {
      const kid = basename(file, '.pem');
      if (!KID.test(kid)) throw new Error(`signing key ${file}: kid must be letters, digits, dot, dash or underscore`);
      keys.set(kid, SigningKeys.fromPem(kid, readFileSync(join(dir, file), 'utf8')));
    }
    const signer = keys.get(signingKid);
    if (!signer) throw new Error(`signing key ${signingKid}.pem not found in the signing keys directory`);
    return new SigningKeys(keys, signer);
  }

  /** For tests: keys held in memory. */
  static fromPems(pems: Record<string, string>, signingKid: string): SigningKeys {
    const keys = new Map(Object.entries(pems).map(([kid, pem]) => [kid, SigningKeys.fromPem(kid, pem)]));
    const signer = keys.get(signingKid);
    if (!signer) throw new Error(`signing key ${signingKid} not found`);
    return new SigningKeys(keys, signer);
  }

  private static fromPem(kid: string, pem: string): SigningKey {
    let privateKey: KeyObject;
    try {
      privateKey = createPrivateKey(pem);
    } catch {
      throw new Error(`signing key ${kid}: not a readable private key`);
    }
    if (privateKey.asymmetricKeyType !== 'rsa') throw new Error(`signing key ${kid}: must be RSA (RS256)`);
    const bits = privateKey.asymmetricKeyDetails?.modulusLength ?? 0;
    if (bits < MIN_MODULUS_BITS) throw new Error(`signing key ${kid}: ${bits} bits, at least ${MIN_MODULUS_BITS} required`);
    return { kid, privateKey, publicKey: createPublicKey(privateKey) };
  }

  publicKey(kid: string): KeyObject | undefined {
    return this.keys.get(kid)?.publicKey;
  }

  /** C13: the public half of every key present, signer or not. */
  async jwks(): Promise<{ keys: JWK[] }> {
    const keys: JWK[] = [];
    for (const k of this.keys.values()) {
      const { kty, n, e } = await exportJWK(k.publicKey);
      keys.push({ kty, kid: k.kid, n, e, use: 'sig', alg: 'RS256' });
    }
    return { keys };
  }
}
