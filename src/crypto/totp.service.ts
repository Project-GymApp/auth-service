import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { OutboxCipher } from './outbox-cipher.service';

/**
 * The code from an operator's phone (015 R-1105): TOTP, RFC 6238 with SHA-1, 6
 * digits and 30 seconds, which is what every authenticator application
 * supports.
 *
 * Keys are sealed at rest under AUTH_OPERATOR_TOTP_KEY - its own key, so the
 * outbox's can change without unlinking every phone - with the row's id as
 * associated data. A key here is always base64.
 */
const KEY_BYTES = 20;
const STEP_SECONDS = 30;
/** Steps accepted before and after the current one: a phone's clock is not this one's. */
const TOLERANCE = 1;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export class Totp {
  private readonly cipher: OutboxCipher;

  constructor(sealingKeyBase64: string) {
    this.cipher = new OutboxCipher(sealingKeyBase64);
  }

  newKey(): string {
    return randomBytes(KEY_BYTES).toString('base64');
  }

  seal(key: string, rowId: string): Buffer {
    return this.cipher.sealToBytes(key, rowId);
  }

  open(sealed: Buffer, rowId: string): string {
    return this.cipher.openBytes(sealed, rowId);
  }

  /** The step whose code this is, or null. The caller stores it, so a code enters once. */
  stepOf(key: string, code: string, now = Date.now()): number | null {
    const current = Math.floor(now / 1000 / STEP_SECONDS);
    let found: number | null = null;
    for (let step = current - TOLERANCE; step <= current + TOLERANCE; step++) {
      const expected = Buffer.from(codeAt(Buffer.from(key, 'base64'), step));
      const given = Buffer.from(code);
      if (given.length === expected.length && timingSafeEqual(given, expected)) found = step;
    }
    return found;
  }

  /** The key as a person types it into the application. */
  asText(key: string): string {
    let bits = '';
    for (const byte of Buffer.from(key, 'base64')) bits += byte.toString(2).padStart(8, '0');
    return (bits.match(/.{1,5}/g) ?? []).map((five) => BASE32[parseInt(five.padEnd(5, '0'), 2)]).join('');
  }

  /** The address the QR carries. */
  uri(key: string, email: string): string {
    return `otpauth://totp/Virtue:${encodeURIComponent(email)}?secret=${this.asText(key)}&issuer=Virtue`;
  }
}

function codeAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
