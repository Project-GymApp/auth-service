import { randomBytes, randomUUID } from 'node:crypto';
import { Totp } from '../../src/crypto/totp.service';

/** RFC 6238 appendix B, SHA-1, cut to the six digits this service uses; and the tolerance of R-1105. */
describe('the code from the phone', () => {
  const totp = new Totp(randomBytes(32).toString('base64'));
  const key = Buffer.from('12345678901234567890').toString('base64');

  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('at %i seconds is %s', (seconds, code) => {
    expect(totp.stepOf(key, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it('accepts one step before and after, and refuses two', () => {
    const at = 1111111109;
    const step = Math.floor(at / 30);
    for (const away of [-1, 0, 1]) expect(totp.stepOf(key, '081804', (at + away * 30) * 1000)).toBe(step);
    for (const away of [-2, 2]) expect(totp.stepOf(key, '081804', (at + away * 30) * 1000)).toBeNull();
  });

  it('refuses anything that is not the code', () => {
    for (const code of ['', '0', '081805', '0818041', 'abcdef']) expect(totp.stepOf(key, code, 1111111109_000)).toBeNull();
  });

  it('writes the key as an application reads it', () => {
    expect(totp.asText(key)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totp.uri(key, 'julian+v@example.com')).toBe('otpauth://totp/Virtue:julian%2Bv%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Virtue');
    expect(Buffer.from(totp.newKey(), 'base64')).toHaveLength(20);
  });

  it('opens a sealed key only for the row it was sealed for', () => {
    const [row, other] = [randomUUID(), randomUUID()];
    const sealed = totp.seal(key, row);
    expect(sealed.toString('latin1')).not.toContain(key);
    expect(totp.open(sealed, row)).toBe(key);
    expect(() => totp.open(sealed, other)).toThrow();
  });
});
