import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * POST /api/v1/auth/recovery against openapi/auth.yaml: 202 with an empty
 * body, whoever is named (FR-014). The enumeration suite compares the cases;
 * this pins the shape.
 */
const PATH = '/api/v1/auth/recovery';

describe('contract: recovery', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  it.each([
    ['a registered employee', () => [gym.tenant.slug, gym.owner.email]],
    ['an unknown address', () => [gym.tenant.slug, 'nobody@example.test']],
    ['an unknown short code', () => ['no-such-gym', gym.owner.email]],
  ])('202 with no body for %s', async (_case, args) => {
    const [tenantSlug, email] = args();
    const res = await svc.api(PATH, { method: 'POST', body: { tenantSlug, email } });
    expect(res.status).toBe(202);
    await expectConforms(res, 'post', PATH);
    await svc.w.recovery.drained();
  });

  it('400 for a malformed body', async () => {
    const res = await svc.api(PATH, { method: 'POST', body: { tenantSlug: gym.tenant.slug } });
    expect(res.status).toBe(400);
    await expectConforms(res, 'post', PATH);
  });
});
