import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Secret } from '../common/sensitive';

/**
 * Password hashing (research R-004): scrypt from node:crypto, N=2^17, r=8,
 * p=1, 16-byte salt. Parameters are encoded in the stored string, so raising
 * them is a rehash on next sign-in, not a reset:
 *
 *   scrypt$<log2 N>$<r>$<p>$<salt b64>$<hash b64>
 */
const LOG_N = 17;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 32;

/**
 * A hash of a random value nobody knows. Sign-in verifies against it when
 * there is no credential, no secret yet, or a lock - so every refusal costs
 * one scrypt, the same as a wrong password (FR-027, SC-007).
 */
export const DUMMY_HASH =
  'scrypt$17$8$1$yfGp/dXEgmh1jo6B4ZqrBw==$5BLD8rOlEW7z5rcZuCWZ8+7P7Wg5vyeUSiMXb2olFHk=';

export async function hashSecret(secret: Secret): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(secret.reveal(), salt, LOG_N, R, P);
  return ['scrypt', LOG_N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

/** Constant-time. A malformed stored value is a refusal, never a throw. */
export async function verifySecret(secret: Secret, stored: string): Promise<boolean> {
  const parsed = parse(stored);
  if (!parsed) {
    // Still pay for one hash, so a corrupt row is not faster than a real one.
    await verifyDummy(secret);
    return false;
  }
  const key = await derive(secret.reveal(), parsed.salt, parsed.logN, parsed.r, parsed.p);
  return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

/** Costs exactly what a real verification costs, and always fails. */
export async function verifyDummy(secret: Secret): Promise<false> {
  const parsed = parse(DUMMY_HASH)!;
  const key = await derive(secret.reveal(), parsed.salt, parsed.logN, parsed.r, parsed.p);
  timingSafeEqual(key, parsed.key);
  return false;
}

/** True when the stored hash was made with parameters other than today's. */
export function needsRehash(stored: string): boolean {
  const parsed = parse(stored);
  return !parsed || parsed.logN !== LOG_N || parsed.r !== R || parsed.p !== P || parsed.key.length !== KEY_BYTES;
}

interface Parsed {
  logN: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

function parse(stored: string): Parsed | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [logN, r, p] = parts.slice(1, 4).map(Number);
  // Bounds stop a tampered row from requesting an absurd cost.
  if (![logN, r, p].every(Number.isInteger) || logN < 10 || logN > 20 || r < 1 || r > 32 || p < 1 || p > 16) {
    return null;
  }
  return { logN, r, p, salt: Buffer.from(parts[4], 'base64'), key: Buffer.from(parts[5], 'base64') };
}

function derive(secret: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  const N = 2 ** logN;
  // scrypt needs 128 * N * r bytes; the default 32 MiB cap is below N=2^17.
  const options: ScryptOptions = { N, r, p, maxmem: 256 * N * r };
  return new Promise((resolve, reject) =>
    scryptCb(secret.normalize('NFKC'), salt, KEY_BYTES, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}
