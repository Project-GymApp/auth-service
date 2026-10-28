import { type DynamicModule, type INestApplication, Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { AppConfig } from './config/config.schema';
import { closeDatabase, openDatabase } from './persistence/db';
import { SigningKeys } from './crypto/signing-keys';
import { SessionTokens } from './crypto/session-token';
import { OutboxCipher } from './crypto/outbox-cipher';
import { HttpClient } from './clients/http';
import { PeopleClient } from './clients/people.client';
import { OrganizationClient } from './clients/organization.client';
import { Broker } from './messaging/broker';
import { DeliveryOutbox } from './messaging/delivery-outbox';
import { Relay } from './messaging/relay';
import { staffDeactivatedConsumer } from './messaging/consumers/staff-deactivated.consumer';
import { tenantSuspendedConsumer } from './messaging/consumers/tenant-suspended.consumer';
import { tenantReactivatedConsumer } from './messaging/consumers/tenant-reactivated.consumer';
import { Catalog } from './domain/catalog';
import { Metrics } from './observability/metrics';
import { Logger, errorCode } from './observability/logging';
import { HealthController } from './observability/health.controller';
import { SessionGuard } from './security/session.guard';
import { PermissionGuard } from './security/permission.guard';
import { OPERATOR_CREDENTIAL, OperatorGuard } from './security/operator.guard';
import { ErrorFilter } from './api/error.filter';
import { correlationMiddleware } from './observability/correlation';
import { Provisioning } from './domain/provisioning';
import { Redemption } from './domain/redemption';
import { OwnerController } from './api/operator/owner.controller';
import { SecretController } from './api/auth/secret.controller';
import { SessionController } from './api/auth/session.controller';
import { JwksController } from './api/internal/jwks.controller';
import { RolesController } from './api/roles/roles.controller';
import { AssignmentsController } from './api/staff/assignments.controller';
import { AuthorizationController } from './api/staff/authorization.controller';
import { CatalogController } from './api/permissions/catalog.controller';
import { RecoveryController } from './api/auth/recovery.controller';
import { ChangeController } from './api/auth/change.controller';
import { Recovery } from './domain/recovery';
import { OriginRateLimit } from './domain/origin-rate-limit';
import { Change } from './domain/change';
import { Roles } from './domain/roles';
import { Assignments } from './domain/assignments';
import { Sessions } from './domain/sessions';
import { SignIn } from './domain/sign-in';

/**
 * Composition root: builds every collaborator once, and the three Nest
 * modules - one per listener - from them (research R-014).
 *
 * Fails at construction, before any port opens, on a missing or undersized
 * signing key or a malformed outbox key. Starts with the database, broker,
 * People and Organization all unreachable.
 */
export interface Wiring {
  readonly config: AppConfig;
  readonly metrics: Metrics;
  readonly keys: SigningKeys;
  readonly tokens: SessionTokens;
  readonly cipher: OutboxCipher;
  readonly deliveries: DeliveryOutbox;
  readonly catalog: Catalog;
  readonly people: PeopleClient;
  readonly organization: OrganizationClient;
  readonly broker: Broker;
  readonly relay: Relay;
  /** People's and Organization's notices this service acts on (research R-011). */
  readonly consumers: ReadonlyArray<{ start(): Promise<void> }>;
  readonly provisioning: Provisioning;
  readonly redemption: Redemption;
  readonly sessions: Sessions;
  readonly signIn: SignIn;
  readonly roles: Roles;
  readonly assignments: Assignments;
  readonly recovery: Recovery;
  readonly changes: Change;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Tenant-facing API and JWKS, port 8083. Grows with each user-story phase. */
export const API_CONTROLLERS: Type[] = [
  SecretController,
  SessionController,
  RecoveryController,
  ChangeController,
  JwksController,
  CatalogController,
  RolesController,
  AssignmentsController,
  AuthorizationController,
];

/** Provisioning step 4, port 9083 - and nowhere else. */
export const OPERATOR_CONTROLLERS: Type[] = [OwnerController];

export function wire(config: AppConfig): Wiring {
  const log = new Logger('app');
  const metrics = new Metrics();
  const keys = SigningKeys.load(config.AUTH_SIGNING_KEYS_DIR, config.AUTH_SIGNING_KID);
  const tokens = new SessionTokens(keys, config.ACCESS_TOKEN_TTL_SECONDS);
  const cipher = new OutboxCipher(config.AUTH_OUTBOX_KEY);
  const catalog = new Catalog();
  const timeout = config.DEPENDENCY_TIMEOUT_MS;
  const people = new PeopleClient(new HttpClient('people', config.PEOPLE_BASE_URL, timeout));
  const organization = new OrganizationClient(new HttpClient('organization', config.ORGANIZATION_BASE_URL, timeout));
  const broker = new Broker(config.BROKER_URL);
  const relay = new Relay(broker, cipher, metrics);
  const deliveries = new DeliveryOutbox(cipher, config.DELIVERY_CEILING_HOURS, metrics);
  const consumers = [
    staffDeactivatedConsumer(broker),
    tenantSuspendedConsumer(broker),
    tenantReactivatedConsumer(broker),
  ];
  const provisioning = new Provisioning(people, organization, deliveries, config.ACTIVATION_TTL_HOURS * 3_600_000);
  const redemption = new Redemption(people, organization, deliveries, metrics, {
    min: config.SECRET_MIN_LENGTH,
    max: config.SECRET_MAX_LENGTH,
  });
  const sessions = new Sessions(tokens, people, organization, catalog, metrics, {
    accessSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
    refreshHours: config.REFRESH_TOKEN_TTL_HOURS,
  });
  const lockout = { threshold: config.LOCKOUT_THRESHOLD, minutes: config.LOCKOUT_MINUTES };
  const recovery = new Recovery(people, organization, deliveries, metrics, new OriginRateLimit(config.RECOVERY_PER_ORIGIN_PER_HOUR), {
    lifetimeMs: config.RECOVERY_TTL_MINUTES * 60_000,
    perCredentialPerHour: config.RECOVERY_PER_CREDENTIAL_PER_HOUR,
  });
  const changes = new Change(people, organization, deliveries, sessions, lockout, {
    min: config.SECRET_MIN_LENGTH,
    max: config.SECRET_MAX_LENGTH,
  });
  const roles = new Roles(catalog);
  const assignments = new Assignments(people, roles, catalog);
  const signIn = new SignIn(people, organization, sessions, metrics, lockout);

  openDatabase(config.DATABASE_URL);

  return {
    config,
    metrics,
    keys,
    tokens,
    cipher,
    deliveries,
    catalog,
    people,
    organization,
    broker,
    relay,
    consumers,
    provisioning,
    redemption,
    sessions,
    signIn,
    roles,
    assignments,
    recovery,
    changes,
    async start() {
      await broker.start(); // never throws
      // Registered now, attached whenever the broker is (re)connected.
      for (const c of consumers) await c.start();
      relay.start(config.RELAY_INTERVAL_MS);
      // A database down at start is not fatal: readiness reports it and the
      // catalog loads on first use.
      await catalog.refresh().catch((err) => log.warn('catalog not loaded at start', { failureClass: errorCode(err) }));
    },
    async stop() {
      await recovery.drained();
      relay.stop();
      await broker.stop();
      await closeDatabase();
    },
  };
}

function provide(w: Wiring) {
  return [
    { provide: Metrics, useValue: w.metrics },
    { provide: SessionTokens, useValue: w.tokens },
    { provide: Catalog, useValue: w.catalog },
    { provide: PeopleClient, useValue: w.people },
    { provide: OrganizationClient, useValue: w.organization },
    { provide: DeliveryOutbox, useValue: w.deliveries },
    { provide: SigningKeys, useValue: w.keys },
    { provide: Provisioning, useValue: w.provisioning },
    { provide: Redemption, useValue: w.redemption },
    { provide: Sessions, useValue: w.sessions },
    { provide: SignIn, useValue: w.signIn },
    { provide: Roles, useValue: w.roles },
    { provide: Assignments, useValue: w.assignments },
    { provide: Recovery, useValue: w.recovery },
    { provide: Change, useValue: w.changes },
  ];
}

@Module({})
export class ApiModule {
  static forRoot(w: Wiring): DynamicModule {
    return {
      module: ApiModule,
      controllers: API_CONTROLLERS,
      providers: [...provide(w), SessionGuard, PermissionGuard],
    };
  }
}

@Module({})
export class OperatorModule {
  static forRoot(w: Wiring): DynamicModule {
    return {
      module: OperatorModule,
      controllers: OPERATOR_CONTROLLERS,
      providers: [...provide(w), { provide: OPERATOR_CREDENTIAL, useValue: w.config.AUTH_OPERATOR_CREDENTIAL }, OperatorGuard],
    };
  }
}

@Module({})
export class ManagementModule {
  static forRoot(w: Wiring): DynamicModule {
    return { module: ManagementModule, controllers: [HealthController], providers: [{ provide: Metrics, useValue: w.metrics }] };
  }
}

export interface Listeners {
  readonly application: INestApplication;
  readonly operator: INestApplication;
  readonly management: INestApplication;
}

/**
 * Opens the three listeners (research R-014). The operator module is mounted
 * on the operator port ONLY, so no route on the published port can reach it,
 * whatever a proxy is told. Port 0 picks a free port, for tests.
 */
export async function serve(
  w: Wiring,
  ports = { application: w.config.APP_PORT, operator: w.config.OPERATOR_PORT, management: w.config.MANAGEMENT_PORT },
): Promise<Listeners> {
  const open = async (module: DynamicModule, port: number) => {
    const server = await NestFactory.create(module, { logger: false });
    server.use(correlationMiddleware);
    server.useGlobalFilters(new ErrorFilter());
    await server.listen(port);
    return server;
  };
  return {
    application: await open(ApiModule.forRoot(w), ports.application),
    operator: await open(OperatorModule.forRoot(w), ports.operator),
    management: await open(ManagementModule.forRoot(w), ports.management),
  };
}
