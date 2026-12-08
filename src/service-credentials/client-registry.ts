import { createPublicKey, type KeyObject } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_MODULUS_BITS } from '../crypto/signing-keys.service';

/**
 * Calling services' PUBLIC keys (001 C21): one `<client-id>.<kid>.pem` file
 * per key in AUTH_SERVICE_CLIENTS_DIR. No secret is held, so this
 * configuration cannot be used to impersonate a service.
 *
 * Rotation is the signing keys' three steps: add the new file, switch the
 * caller to it, remove the old one. Start fails - naming the file, never its
 * content - on a key that is unreadable, not RSA, or under 3072 bits.
 */
const FILE = /^([a-z][a-z0-9-]*)\.([A-Za-z0-9_-]+)\.pem$/;

export class ClientRegistry {
  private constructor(private readonly keys: ReadonlyMap<string, KeyObject>) {}

  /** An absent or empty directory registers nobody: every request is then invalid_client. */
  static load(dir: string | undefined): ClientRegistry {
    const keys = new Map<string, KeyObject>();
    if (!dir || !existsSync(dir)) return new ClientRegistry(keys);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.pem')).sort()) {
      const m = FILE.exec(file);
      if (!m) throw new Error(`service client key ${file}: name must be <client-id>.<kid>.pem`);
      keys.set(`${m[1]}/${m[2]}`, ClientRegistry.fromPem(file, readFileSync(join(dir, file), 'utf8')));
    }
    return new ClientRegistry(keys);
  }

  /** For tests: keys held in memory, by client and kid. */
  static fromPems(pems: Record<string, string>): ClientRegistry {
    return new ClientRegistry(new Map(Object.entries(pems).map(([id, pem]) => [id, ClientRegistry.fromPem(id, pem)])));
  }

  private static fromPem(name: string, pem: string): KeyObject {
    let key: KeyObject;
    try {
      key = createPublicKey(pem);
    } catch {
      throw new Error(`service client key ${name}: not a readable public key`);
    }
    if (key.asymmetricKeyType !== 'rsa') throw new Error(`service client key ${name}: must be RSA (RS256)`);
    const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
    if (bits < MIN_MODULUS_BITS) throw new Error(`service client key ${name}: ${bits} bits, at least ${MIN_MODULUS_BITS} required`);
    return key;
  }

  key(client: string, kid: string): KeyObject | undefined {
    return this.keys.get(`${client}/${kid}`);
  }
}
