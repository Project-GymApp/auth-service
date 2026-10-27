import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes a development signing key: keys/<kid>.pem, 3072-bit RSA (research
 * R-005). The kid is the file name. keys/ is gitignored.
 *
 *   pnpm dev:keys          # keys/dev-1.pem
 *   pnpm dev:keys dev-2    # a second key, for rehearsing rotation
 */
const kid = process.argv[2] ?? 'dev-1';
const dir = process.env.AUTH_SIGNING_KEYS_DIR ?? 'keys';
const file = join(dir, `${kid}.pem`);

if (existsSync(file)) {
  console.error(`${file} already exists - refusing to overwrite a key that may be signing`);
  process.exit(1);
}

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
mkdirSync(dir, { recursive: true });
writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

console.log(`wrote ${file}`);
console.log(`AUTH_SIGNING_KID=${kid}`);
