import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { SessionTokens } from '../../src/crypto/session-token.service';
import { RunningService, urlOf } from '../support/service';

/**
 * US3 (FR-031, FR-223, SC-016, SC-017): a session verified in a SEPARATE
 * process holding only the JWKS URL - then again with this service stopped.
 * A token altered by its holder, or expired, fails.
 */
interface Verdict {
  ok: boolean;
  payload?: Record<string, unknown>;
  code?: string;
}

describe('external verification', () => {
  let svc: RunningService;
  let child: ChildProcessWithoutNullStreams;
  let jwksUrl: string;
  const pending: Array<(v: Verdict) => void> = [];

  beforeAll(async () => {
    svc = await RunningService.start();
    jwksUrl = urlOf(svc.l.application, '/internal/v1/.well-known/jwks.json');
    child = spawn(process.execPath, [join(__dirname, '..', 'support', 'remote-verifier.mjs'), jwksUrl], {
      cwd: join(__dirname, '..', '..'),
    });
    createInterface({ input: child.stdout }).on('line', (line) => pending.shift()?.(JSON.parse(line)));
  });

  afterAll(async () => {
    child.kill();
    await svc.close();
  });

  const verify = (token: string) =>
    new Promise<Verdict>((resolve) => {
      pending.push(resolve);
      child.stdin.write(token + '\n');
    });

  /** The holder edits the payload and keeps the signature. */
  function tamper(token: string, edit: (claims: Record<string, unknown>) => void): string {
    const [header, payload, signature] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    edit(claims);
    return [header, Buffer.from(JSON.stringify(claims)).toString('base64url'), signature].join('.');
  }

  it('AS-1, AS-2: verifies with the published material alone, then with this service stopped; altered or expired tokens fail', async () => {
    const owner = await svc.activatedOwner();
    const { accessToken } = await svc.session(owner, owner.secret);
    const shortLived = await new SessionTokens(svc.w.keys, 1).issue({
      tenantId: owner.tenant.tenantId,
      userId: owner.owner.userId,
      staffId: owner.owner.staffId!,
      perms: [],
    });

    const first = await verify(accessToken);
    expect(first.ok).toBe(true);
    expect(first.payload).toMatchObject({
      tenant: owner.tenant.tenantId,
      sub: owner.owner.userId,
      staff: owner.owner.staffId,
      perms: [...(await svc.w.catalog.all())].sort(),
    });

    // Stop every listener. Nothing of this service is reachable now.
    await svc.stopListening();
    await expect(fetch(jwksUrl)).rejects.toThrow();

    expect((await verify(accessToken)).ok).toBe(true);

    // AS-3, SC-017: a changed tenant, an added permission, an extended expiry.
    const altered = [
      tamper(accessToken, (c) => (c.tenant = '00000000-0000-4000-8000-000000000000')),
      tamper(accessToken, (c) => (c.perms = [...(c.perms as string[]), 'platform.admin'])),
      tamper(accessToken, (c) => (c.exp = (c.exp as number) + 86_400)),
    ];
    for (const token of altered) {
      expect(await verify(token)).toEqual({ ok: false, code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
    }

    // AS-5: once its validity period has elapsed.
    await new Promise((r) => setTimeout(r, 2100));
    expect(await verify(shortLived)).toEqual({ ok: false, code: 'ERR_JWT_EXPIRED' });
  });
});
