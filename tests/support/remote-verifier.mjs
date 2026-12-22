import { createInterface } from 'node:readline';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const jwks = createRemoteJWKSet(new URL(process.argv[2]));

for await (const line of createInterface({ input: process.stdin })) {
  try {
    const { payload } = await jwtVerify(line.trim(), jwks, { algorithms: ['RS256'], issuer: 'virtue-auth' });
    console.log(JSON.stringify({ ok: true, payload }));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, code: err.code ?? err.name }));
  }
}
