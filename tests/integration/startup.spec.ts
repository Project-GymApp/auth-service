import { createCore } from '../../src/app';
import { loadConfig } from '../../src/config/app-config';
import { appUrl } from '../support/db';
import { boot, testEnv, urlOf } from '../support/service';

/**
 * The service starts with nothing else running,
 * reports live, and is ready exactly when its own database is. Bad configuration refuses to start without echoing a value.
 */
const env = testEnv;
const url = urlOf;

const shut = (running: { close(): Promise<void> }) => running.close();

describe('startup', () => {
  it('refuses bad configuration, naming variables and never values', () => {
    const e = env({ AUTH_OPERATOR_CREDENTIAL: 'too-short-secret-value', AUTH_OUTBOX_KEY: 'bm90LTMyLWJ5dGVz', AUTH_OPERATOR_TOTP_KEY: 'c2hvcnQ=' });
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
    expect(message).toMatch(/AUTH_OPERATOR_TOTP_KEY/);
    expect(message).not.toContain('too-short-secret-value');
    expect(message).not.toContain('bm90LTMyLWJ5dGVz');
  });

  it('refuses to start without its signing key', async () => {
    await expect(createCore(env({ AUTH_SIGNING_KID: 'absent' }))).rejects.toThrow(/absent\.pem not found/);
  });

  it('starts with the database, broker, People and Organization all down: live, not ready', async () => {
    const running = await boot(env());
    try {
      const { management, application, operator } = running.l;
      expect((await fetch(url(management, '/health/live'))).status).toBe(200);
      const ready = await fetch(url(management, '/health/ready'));
      expect(ready.status).toBe(503);
      // Down, and why - never the driver's message, which can name hosts and roles.
      expect(await ready.json()).toEqual({
        status: 'error',
        info: {},
        error: { database: { status: 'down' } },
        details: { database: { status: 'down' } },
      });

      // Unknown routes answer in the problem-details shape, with a correlation id.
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

  it('counts each visitor behind the proxy, and does not believe an address the visitor writes', async () => {
    const running = await boot(env({ RECOVERY_PER_ORIGIN_PER_HOUR: '1' }));
    try {
      const { metrics, recovery } = running.w;
      const from = async (forwarded: string) => {
        const res = await fetch(url(running.l.application, '/api/v1/auth/recovery'), {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded },
          body: JSON.stringify({ tenantSlug: 'iron-house', email: 'laura@example.com' }),
        });
        expect(res.status).toBe(202);
        await recovery.drained();
        return /limit="per_origin"\} (\d+)/.exec(await metrics.scrape())?.[1];
      };
      expect(await from('203.0.113.10')).toBeUndefined();
      expect(await from('203.0.113.11')).toBeUndefined();
      // What the proxy adds is the last address; the ones before it are the visitor's own words.
      expect(await from('198.51.100.7, 203.0.113.10')).toBe('1');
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
