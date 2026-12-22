import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Sealed } from './interfaces/sealed.interface';

export class OutboxCipher {
  private readonly key: Buffer;

  constructor(keyBase64: string) {
    this.key = Buffer.from(keyBase64, 'base64');
    if (this.key.length !== 32) throw new Error('outbox key must be 32 bytes');
  }

  seal(plaintext: string, rowId: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(rowId));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { ciphertext, iv, authTag: cipher.getAuthTag() };
  }

  sealToBytes(plaintext: string, rowId: string): Buffer {
    const { iv, authTag, ciphertext } = this.seal(plaintext, rowId);
    return Buffer.concat([iv, authTag, ciphertext]);
  }

  openBytes(packed: Buffer, rowId: string): string {
    return this.open({ iv: packed.subarray(0, 12), authTag: packed.subarray(12, 28), ciphertext: packed.subarray(28) }, rowId);
  }

  open(sealed: Sealed, rowId: string): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, sealed.iv);
    decipher.setAAD(Buffer.from(rowId));
    decipher.setAuthTag(sealed.authTag);
    return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString('utf8');
  }
}
