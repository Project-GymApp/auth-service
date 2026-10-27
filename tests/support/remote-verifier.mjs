// A stand-in for every other Virtue service (US3, SC-016): a separate process
// that knows nothing but the JWKS URL. It reads one token per line on stdin
// and answers one JSON line on stdout. It never calls Auth to authorize -
// only to fetch public keys, which it then caches - so once warmed it keeps
// verifying with Auth stopped.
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
