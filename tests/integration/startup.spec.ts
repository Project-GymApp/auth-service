import { loadConfig } from '../../src/config/config.schema';
import { type Listeners, type Wiring, serve, wire } from '../../src/app';
import { appUrl } from '../support/db';
import { testEnv, urlOf } from '../support/service';

/**
 * The Phase 2 checkpoint: the service starts with nothing else running,
 * reports live, and is ready exactly when its own database is (FR-095,
 * SC-031). Bad configuration refuses to start without echoing a value.
 */
const env = testEnv;
const url = urlOf;

async function boot(e: NodeJS.ProcessEnv): Promise<{ w: Wiring; l: Listeners }> {
  const w = wire(loadConfig(e));
  await w.start();
  const l = await serve(w, { application: 0, operator: 0, management: 0 });
  return { w, l };
}

async function shut({ w, l }: { w: Wiring; l: Listeners }): Promise<void> {
  for (const s of Object.values(l)) await s.close();
  await w.stop();
}

describe('startup', () => {
  it('refuses bad configuration, naming variables and never values', () => {
    const e = env({ AUTH_OPERATOR_CREDENTIAL: 'too-short-secret-value', AUTH_OUTBOX_KEY: 'bm90LTMyLWJ5dGVz' });
    delete e.PEOPLE_BASE_URL;
    let message = '';
    try {
      loadConfig(e);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/PEOPLE_BASE_URL/);
    expect(message).toMatch(/AUTH_OPERATOR_CREDENTIAL/);
    expect(message).toMatch(/AUTH_OUTBOX_KEY/);
    expect(message).not.toContain('too-short-secret-value');
    expect(message).not.toContain('bm90LTMyLWJ5dGVz');
  });

  it('refuses to start without its signing key', () => {
    expect(() => wire(loadConfig(env({ AUTH_SIGNING_KID: 'absent' })))).toThrow(/absent\.pem not found/);
  });

  it('starts with the database, broker, People and Organization all down: live, not ready', async () => {
    const running = await boot(env());
    try {
      const { management, application, operator } = running.l;
      expect((await fetch(url(management, '/health/live'))).status).toBe(200);
      const ready = await fetch(url(management, '/health/ready'));
      expect(ready.status).toBe(503);
      expect(await ready.json()).toEqual({ status: 'DOWN' });

      // Unknown routes answer in 001's error shape, with a correlation id.
      const res = await fetch(url(application, '/api/v1/nothing-here'), {
        headers: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        type: 'https://virtue.app/errors/not-found',
        title: 'Not found',
        status: 404,
        instance: '/api/v1/nothing-here',
        correlationId: '4bf92f3577b34da6a3ce929d0e0e4736',
        errors: [],
      });
      expect((await fetch(url(operator, '/health/live'))).status).toBe(404);
    } finally {
      await shut(running);
    }
  });

  it('is ready when its own database is, whatever else is down', async () => {
    const running = await boot(env({ DATABASE_URL: appUrl() }));
    try {
      const { management } = running.l;
      expect((await fetch(url(management, '/health/ready'))).status).toBe(200);
      const metrics = await fetch(url(management, '/metrics'));
      expect(metrics.status).toBe(200);
      expect(metrics.headers.get('content-type')).toMatch(/^text\/plain/);
    } finally {
      await shut(running);
    }
  });

  it('never echoes a malformed body', async () => {
    const running = await boot(env());
    try {
      const res = await fetch(url(running.l.application, '/api/v1/auth/sign-in'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"password": "hunter2-hunter2-hunter2" oops',
      });
      expect(await res.text()).not.toContain('hunter2');
    } finally {
      await shut(running);
    }
  });
});
