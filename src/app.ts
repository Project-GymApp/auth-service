import { type DynamicModule, type INestApplication, type INestApplicationContext, Module, type Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ApiErrorFilter } from './common/filters/api-error.filter';
import { validationPipe } from './common/validation';
import type { AppConfig } from './config/app-config';
import { CoreModule } from './core.module';
import { HealthModule } from './health/health.module';
import { JwksModule } from './jwks/jwks.module';
import { correlationMiddleware } from './observability/correlation';
import { OperatorModule } from './provisioning/operator.module';
import { OperatorsModule } from './operators/operators.module';
import { OwnerAccessModule } from './owner-access/owner-access.module';
import { PermissionsModule } from './permissions/permissions.module';
import { RecoveryModule } from './recovery/recovery.module';
import { RolesModule } from './roles/roles.module';
import { SecretsModule } from './secrets/secrets.module';
import { ServiceCredentialsModule } from './service-credentials/service-credentials.module';
import { SessionsModule } from './sessions/sessions.module';
import { SharedModule } from './shared.module';
import { SignInModule } from './sign-in/sign-in.module';
import { StaffModule } from './staff/staff.module';
import { ClientAccessModule } from './client-access/client-access.module';
import { MeModule } from './me/me.module';
import type { Listeners } from './common/interfaces/listeners.interface';

/**
 * Three listeners, each its own Nest application over the
 * one core:
 *
 * - 8083  `/api/v1/**` for the client application, and `/internal/v1/**` (JWKS, and owner provisioning on a service token)
 * - 9083  `/operator/v1/**` - provisioning step 4, and the console's entrance and operators, mounted on this port only
 * - 8183  health and metrics
 *
 * The operator modules are imported by the operator listener ONLY, so no route
 * on the published port can reach it, whatever a proxy is told.
 */
export const API_MODULES: Type[] = [SignInModule, SessionsModule, RecoveryModule, SecretsModule, PermissionsModule, RolesModule, StaffModule, ClientAccessModule, MeModule, JwksModule, ServiceCredentialsModule, OwnerAccessModule];
export const OPERATOR_MODULES: Type[] = [OperatorModule, OperatorsModule];
export const MANAGEMENT_MODULES: Type[] = [HealthModule];

const controllersOf = (modules: Type[]): Type[] =>
  modules.flatMap((m) => (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, m) as Type[] | undefined) ?? []);

/** Every route served on 8083, and on 9083 - for the conformance and cross-tenant suites. */
export const API_CONTROLLERS = controllersOf(API_MODULES);
export const OPERATOR_CONTROLLERS = controllersOf(OPERATOR_MODULES);

/**
 * Builds the core and runs its bootstrap hooks. Rejects - before any port
 * opens - on bad configuration, a missing or undersized signing key or a
 * malformed outbox key. Starts with the database, broker, People and
 * Organization all unreachable.
 */
export function createCore(env: NodeJS.ProcessEnv = process.env): Promise<INestApplicationContext> {
  // abortOnError: false, or Nest calls process.abort() instead of rejecting.
  return NestFactory.createApplicationContext(CoreModule.forRoot(env), { logger: false, abortOnError: false });
}

@Module({})
class ListenerModule {}

/** Opens the three listeners over `core`. Port 0 picks a free port, for tests. */
export async function serve(core: INestApplicationContext, ports?: { application: number; operator: number; management: number }): Promise<Listeners> {
  const config = core.get<ConfigService<AppConfig, true>>(ConfigService);
  const p = ports ?? {
    application: config.get('APP_PORT', { infer: true }),
    operator: config.get('OPERATOR_PORT', { infer: true }),
    management: config.get('MANAGEMENT_PORT', { infer: true }),
  };
  const open = async (modules: Type[], port: number, problemDetails: boolean): Promise<INestApplication> => {
    const root: DynamicModule = { module: ListenerModule, imports: [SharedModule.from(core), ...modules] };
    const app = await NestFactory.create<NestExpressApplication>(root, { logger: false, abortOnError: false });
    // The limits count each visitor, not the proxy in front of them; an address a caller writes itself is not believed.
    app.set('trust proxy', config.get('TRUSTED_PROXIES', { infer: true }));
    app.use(correlationMiddleware);
    app.useGlobalPipes(validationPipe());
    // The problem-details shape is for the API surfaces; health keeps Terminus's own.
    if (problemDetails) app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(port);
    return app;
  };
  return {
    application: await open(API_MODULES, p.application, true),
    operator: await open(OPERATOR_MODULES, p.operator, true),
    management: await open(MANAGEMENT_MODULES, p.management, false),
  };
}

/** Listeners first - draining in-flight recovery - then the core: relay, broker, pool. */
export async function shutdown(core: INestApplicationContext, listeners: Listeners): Promise<void> {
  for (const app of Object.values(listeners)) await app.close();
  await core.close();
}
