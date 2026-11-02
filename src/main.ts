import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { createCore, serve, shutdown } from './app';
import { Logger } from './observability/logging';

/**
 * Starts with the database, broker, People and Organization all down. Refuses
 * to start on bad configuration or a missing or weak signing key.
 */
async function bootstrap(): Promise<void> {
  const log = new Logger('bootstrap');
  // A local .env, for development; variables already set always win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const core = await createCore();
  const listeners = await serve(core);

  for (const [name, app] of Object.entries(listeners)) {
    log.info(`${name} listening`, { detail: await app.getUrl() });
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void (async () => {
        log.info('shutting down', { detail: signal });
        await shutdown(core, listeners);
        process.exit(0);
      })();
    });
  }
}

bootstrap().catch((err: Error) => {
  // The message names a variable or a key file, never a value (app-config.ts, signing-keys.ts).
  new Logger('bootstrap').error('refusing to start', { detail: err.message });
  process.exit(1);
});
