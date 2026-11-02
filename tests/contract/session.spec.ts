import { randomBytes, randomUUID } from 'node:crypto';
import { splitTenant } from '../../src/crypto/tokens';
import { RefreshToken } from '../../src/common/sensitive';
import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * C11 - sign-in, refresh, revoke - against openapi/auth.yaml and 001
 * tokens.md as amended (research R-006, R-007, R-014).
 *
 * Sign-in's 401 is one body for every refusal class FR-026-FR-028 lists.
 */
const SIGN_IN = '/api/v1/auth/sign-in';
const REFRESH = '/api/v1/auth/refresh';
const REVOKE = '/api/v1/auth/revoke';

describe('contract: sessions', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  describe('sign-in', () => {
    it('200: a pair whose access token carries exactly the session, and a refresh token naming its tenant', async () => {
      const res = await svc.signIn(owner, owner.secret);
      expect(res.status).toBe(200);
      const body = (await expectConforms(res, 'post', SIGN_IN)) as { accessToken: string; refreshToken: string; expiresIn: number };
      expect(body.expiresIn).toBe(600);
      const session = await svc.w.tokens.verify(body.accessToken);
      expect(session).toMatchObject({
        tenantId: owner.tenant.tenantId,
        userId: owner.owner.userId,
        staffId: owner.owner.staffId,
        perms: [...(await svc.w.catalog.all())].sort(),
      });
      expect(splitTenant(new RefreshToken(body.refreshToken))).toBe(owner.tenant.tenantId);
    });

    it('the short code is matched case-insensitively (FR-029)', async () => {
      expect((await svc.signIn(owner, owner.secret, owner.owner.email, owner.tenant.slug.toUpperCase())).status).toBe(200);
    });

    describe('401: one body for every refusal (FR-026-FR-028, SC-007)', () => {
      let expected: string;

      /** Body text with the per-request correlation id removed - otherwise byte for byte. */
      async function refusal(res: Response): Promise<string> {
        expect(res.status).toBe(401);
        const body = (await expectConforms(res, 'post', SIGN_IN)) as Record<string, unknown>;
        delete body.correlationId;
        return JSON.stringify(body);
      }

      beforeAll(async () => {
        expected = await refusal(await svc.signIn(owner, 'not the right secret at all'));
        expect(JSON.parse(expected)).toMatchObject({ type: 'https://virtue.app/errors/invalid-credentials', status: 401 });
      });

      const cases: Array<[string, () => Promise<Response>]> = [
        ['an unknown short code', () => svc.signIn(owner, owner.secret, owner.owner.email, 'no-such-gym')],
        ['an unknown person', () => svc.signIn(owner, owner.secret, 'nobody@example.test')],
        ['a person with no staff profile', async () => {
          const client = svc.stubs.addStaff(owner.tenant.tenantId, { staffId: null, staffStatus: null });
          return svc.signIn(owner, owner.secret, client.email);
        }],
        ['an inactive employee', async () => {
          const g = await svc.activatedOwner();
          g.owner.staffStatus = 'INACTIVE';
          return svc.signIn(g, g.secret);
        }],
        ['a credential never set (AS-3 of US1)', async () => {
          const g = svc.gym();
          await svc.provisionOwner(g);
          g.tenant.provisioningState = 'COMPLETE';
          return svc.signIn(g, 'whatever the secret might be');
        }],
        ['a locked credential, with the right secret', async () => {
          const g = await svc.activatedOwner();
          await svc.owner.query("UPDATE credentials SET locked_until = now() + interval '15 minutes' WHERE staff_id = $1", [g.owner.staffId]);
          return svc.signIn(g, g.secret);
        }],
        ['a suspended gym, with the right secret', async () => {
          const g = await svc.activatedOwner();
          g.tenant.status = 'SUSPENDED';
          return svc.signIn(g, g.secret);
        }],
        ['incomplete provisioning, with the right secret', async () => {
          const g = await svc.activatedOwner();
          g.tenant.provisioningState = 'OWNER_PENDING';
          return svc.signIn(g, g.secret);
        }],
        ['People down, with the right secret', async () => {
          svc.stubs.mode.people = 'refuse';
          return svc.signIn(owner, owner.secret);
        }],
        ['Organization hanging, with the right secret', async () => {
          svc.stubs.mode.organization = 'hang';
          return svc.signIn(owner, owner.secret);
        }],
      ];

      it.each(cases)('%s', async (_case, attempt) => {
        expect(await refusal(await attempt())).toBe(expected);
      });
    });

    it('400 for a malformed body', async () => {
      const res = await svc.api(SIGN_IN, { method: 'POST', body: { tenantSlug: 'x', email: 'y' } });
      expect(res.status).toBe(400);
      await expectConforms(res, 'post', SIGN_IN);
    });
  });

  describe('refresh', () => {
    it('200: a new pair; the presented token is retired', async () => {
      const first = await svc.session(owner, owner.secret);
      const res = await svc.refresh(first.refreshToken);
      expect(res.status).toBe(200);
      const next = (await expectConforms(res, 'post', REFRESH)) as { refreshToken: string };
      expect(next.refreshToken).not.toBe(first.refreshToken);
      const again = await svc.refresh(first.refreshToken);
      expect(again.status).toBe(401);
      await expectConforms(again, 'post', REFRESH);
    });

    it.each([
      ['garbage', () => 'not-a-token'],
      ['well formed but unknown', () => Buffer.concat([randomBytes(16), randomBytes(32)]).toString('base64url')],
      ['an unknown tenant prefix', () => Buffer.concat([Buffer.from(randomUUID().replace(/-/g, ''), 'hex'), randomBytes(32)]).toString('base64url')],
    ])('401 for %s', async (_case, token) => {
      const res = await svc.refresh(token());
      expect(res.status).toBe(401);
      await expectConforms(res, 'post', REFRESH);
    });
  });

  describe('revoke', () => {
    it.each([
      ['a live token', async () => (await svc.session(owner, owner.secret)).refreshToken],
      ['garbage', async () => 'not-a-token'],
      ['an unknown token', async () => randomBytes(48).toString('base64url')],
    ])('204 for %s', async (_case, token) => {
      const res = await svc.revoke(await token());
      expect(res.status).toBe(204);
      await expectConforms(res, 'post', REVOKE);
    });

    it('a revoked token cannot be renewed (AS-4)', async () => {
      const { refreshToken } = await svc.session(owner, owner.secret);
      await svc.revoke(refreshToken);
      expect((await svc.refresh(refreshToken)).status).toBe(401);
    });
  });
});
