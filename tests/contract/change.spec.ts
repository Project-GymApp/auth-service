import { RunningService, type Gym } from '../support/service';
import { expectConforms } from '../support/openapi';

/**
 * POST /api/v1/auth/secret/change against openapi/auth.yaml (FR-018,
 * research R-015): 200 with a fresh pair; 401 without a session, with a wrong
 * current secret, or with an address that is not the caller's; 422 for a new
 * secret out of bounds; 503 when People or Organization is down.
 */
const PATH = '/api/v1/auth/secret/change';

describe('contract: self-service change', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
  });

  async function signedIn(): Promise<Gym & { secret: string; token: string }> {
    const g = await svc.activatedOwner();
    return { ...g, token: (await svc.session(g, g.secret)).accessToken };
  }

  it('200 with a fresh pair', async () => {
    const g = await signedIn();
    const res = await svc.changeSecret(g.token, { currentSecret: g.secret, newSecret: 'a brand new long secret', email: g.owner.email });
    expect(res.status).toBe(200);
    const pair = (await expectConforms(res, 'post', PATH)) as { accessToken: string };
    await expect(svc.w.tokens.verify(pair.accessToken)).resolves.toMatchObject({ staffId: g.owner.staffId });
  });

  it('401 without a session, with a wrong current secret, and with an address not the caller\'s', async () => {
    const g = await signedIn();
    const colleague = svc.stubs.addStaff(g.tenant.tenantId);
    const body = { currentSecret: g.secret, newSecret: 'a brand new long secret', email: g.owner.email };

    const none = await svc.api(PATH, { method: 'POST', body });
    expect(none.status).toBe(401);
    await expectConforms(none, 'post', PATH);
    for (const over of [{ currentSecret: 'not the current one' }, { email: colleague.email }, { email: 'nobody@example.test' }]) {
      const res = await svc.changeSecret(g.token, { ...body, ...over });
      expect(res.status).toBe(401);
      await expectConforms(res, 'post', PATH);
    }
    // None of those changed anything: the original secret still signs in.
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
  });

  it('422 for a new secret out of bounds, naming the field', async () => {
    const g = await signedIn();
    const res = await svc.changeSecret(g.token, { currentSecret: g.secret, newSecret: 'short', email: g.owner.email });
    expect(res.status).toBe(422);
    expect(await expectConforms(res, 'post', PATH)).toMatchObject({ errors: [{ field: 'newSecret' }] });
  });

  it.each([
    ['People', 'people'],
    ['Organization', 'organization'],
  ] as const)('503 when %s is unavailable - and nothing changes', async (_name, service) => {
    const g = await signedIn();
    svc.stubs.mode[service] = 'refuse';
    const res = await svc.changeSecret(g.token, { currentSecret: g.secret, newSecret: 'a brand new long secret', email: g.owner.email });
    expect(res.status).toBe(503);
    await expectConforms(res, 'post', PATH);
    svc.stubs.mode[service] = 'answer';
    expect((await svc.signIn(g, g.secret)).status).toBe(200);
  });

  it('400 for a malformed body', async () => {
    const g = await signedIn();
    const res = await svc.authed(g.token, PATH, { method: 'POST', body: { newSecret: 'x' } });
    expect(res.status).toBe(400);
    await expectConforms(res, 'post', PATH);
  });
});
