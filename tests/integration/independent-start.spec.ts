import { randomUUID } from 'node:crypto';
import { appUrl } from '../support/db';
import { RunningService, boot, testEnv, urlOf } from '../support/service';
import { waitFor } from '../support/wait';

/**
 * This service starts and is ready with People,
 * Organization and the broker all down; roles and the catalog work, because
 * they need only its own database; recovery still answers 202. And a
 * delivery request written while the broker is away waits in
 * delivery_outbox, then goes out when it returns.
 */
describe('independent start', () => {
  it('ready with every dependency but its database down; roles and catalog work; recovery answers 202', async () => {
    const running = await boot(testEnv({ DATABASE_URL: appUrl() })); // broker unreachable: never throws
    const { w, l } = running;
    try {
      expect((await fetch(urlOf(l.management, '/health/ready'))).status).toBe(200);
      expect(w.broker.isConnected).toBe(false);

      // A session from the keys alone: sign-in would need People, which is down.
      const token = await w.tokens.issue({
        tenantId: randomUUID(),
        userId: randomUUID(),
        staffId: randomUUID(),
        perms: ['roles.read', 'roles.write'],
      });
      const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      expect((await fetch(urlOf(l.application, '/api/v1/permissions'), { headers: auth })).status).toBe(200);
      const created = await fetch(urlOf(l.application, '/api/v1/roles'), {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ name: 'Works offline', permissions: ['clients.read'] }),
      });
      expect(created.status).toBe(201);
      expect((await fetch(urlOf(l.application, '/api/v1/roles'), { headers: auth })).status).toBe(200);

      const recovery = await fetch(urlOf(l.application, '/api/v1/auth/recovery'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantSlug: 'any-gym', email: 'someone@example.test' }),
      });
      expect(recovery.status).toBe(202);
      await w.recovery.drained();
    } finally {
      await running.close();
    }
  });

  it('a recovery while the broker is away waits in delivery_outbox, and goes out when it returns', async () => {
    const svc = await RunningService.start();
    try {
      const g = await svc.activatedOwner();
      const t = g.tenant.tenantId;
      // Every tenant's: a pass takes 100, and other suites leave theirs waiting.
      await svc.owner.query('DELETE FROM delivery_outbox');

      await svc.w.broker.stop();
      expect((await svc.recover(g)).status).toBe(202);
      await svc.w.relay.drain();
      const waiting = await svc.owner.query('SELECT attempts FROM delivery_outbox WHERE tenant_id = $1', [t]);
      expect(waiting.rows).toEqual([{ attempts: 1 }]);

      await svc.w.broker.start();
      await waitFor(() => svc.w.broker.isConnected, 10_000, 'broker');
      await waitFor(async () => {
        await svc.w.relay.drain();
        return (await svc.owner.query('SELECT 1 FROM delivery_outbox WHERE tenant_id = $1', [t])).rowCount === 0;
      }, 10_000, 'the waiting request to go out');
    } finally {
      await svc.close();
    }
  });
});
