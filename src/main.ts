import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { loadConfig } from './config/config.schema';
import { serve, wire } from './app';
import { Logger } from './observability/logging';

/**
 * Three listeners (research R-014):
 *
 * - 8083  `/api/v1/**` for the client application, and `/internal/v1/**` (JWKS)
 * - 9083  `/operator/v1/**` - provisioning step 4, mounted on this port only
 * - 8183  health and metrics
 *
 * Starts with the database, broker, People and Organization all down. Refuses
 * to start on bad configuration or a missing or weak signing key.
 */
async function bootstrap(): Promise<void> {
  const log = new Logger('bootstrap');
  // A local .env, for development; variables already set always win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = loadConfig();
  const app = wire(config);
  await app.start();
  const listeners = await serve(app);

  for (const [name, port] of [
    ['application', config.APP_PORT],
    ['operator', config.OPERATOR_PORT],
    ['management', config.MANAGEMENT_PORT],
  ] as const) {
    log.info(`${name} listening`, { detail: `port ${port}` });
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void (async () => {
        log.info('shutting down', { detail: signal });
        for (const server of Object.values(listeners)) await server.close();
        await app.stop();
        process.exit(0);
      })();
    });
  }
}

bootstrap().catch((err: Error) => {
  // The message names a variable or a key file, never a value (config.schema.ts, signing-keys.ts).
  new Logger('bootstrap').error('refusing to start', { detail: err.message });
  process.exit(1);
});
