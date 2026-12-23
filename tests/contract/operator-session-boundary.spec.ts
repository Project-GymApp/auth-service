import { randomUUID } from 'node:crypto';
import { RunningService } from '../support/service';
import { servedRoutes } from '../support/routes';

const NO_SESSION = [
  'post /api/v1/auth/sign-in',
  'post /api/v1/auth/refresh',
  'post /api/v1/auth/revoke',
  'post /api/v1/auth/recovery',
  'post /api/v1/auth/secret',
  'post /api/v1/auth/registration/state',
  'post /api/v1/auth/registration',
  'post /api/v1/auth/email-change/confirm',
  'post /internal/v1/oauth/token',
  'get /internal/v1/.well-known/jwks.json',
];

describe('contract: an operator of Virtue enters no gym (015 FR-023)', () => {
  let svc: RunningService;
  beforeAll(async () => (svc = await RunningService.start()));
  afterAll(() => svc.close());

  it.each(['an operator token', 'nobody'])('every route that takes a session or a service token answers 401 to %s', async (who) => {
    const claims = { operatorId: randomUUID(), sessionId: randomUUID() };
    const { token } = await svc.w.operatorTokens.issue(claims, new Date(Date.now() + 3_600_000));
    const { API_CONTROLLERS } = await import('../../src/app');
    const served = servedRoutes(API_CONTROLLERS);
    expect(served).toEqual(expect.arrayContaining(NO_SESSION));
    const guarded = served.filter((r) => !NO_SESSION.includes(r));
    expect(guarded.length).toBeGreaterThan(10);
    for (const route of guarded) {
      const [method, path] = route.split(' ');
      const url = path.replace(/\{[^}]+\}/g, randomUUID());
      const init = { method: method.toUpperCase(), ...(method === 'get' ? {} : { body: {} }) };
      const res = who === 'nobody' ? await svc.api(url, init) : await svc.authed(token, url, init);
      expect(`${route} ${res.status}`).toBe(`${route} 401`);
    }
  });
});
