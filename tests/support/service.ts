import { type KeyObject, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { TenantTransaction } from '../../src/database/tenant-transaction.service';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import type { Client } from 'pg';
import { createCore, serve, shutdown } from '../../src/app';
import type { Listeners } from '../../src/common/interfaces/listeners.interface';
import { RecoveryService } from '../../src/recovery/recovery.service';
import { OperatorTokens } from '../../src/crypto/operator-token.service';
import { OutboxCipher } from '../../src/crypto/outbox-cipher.service';
import { SessionTokens } from '../../src/crypto/session-token.service';
import { SigningKeys } from '../../src/crypto/signing-keys.service';
import { Broker } from '../../src/messaging/broker.service';
import type { DeliveryPayload } from '../../src/messaging/interfaces/delivery-payload.interface';
import { Relay } from '../../src/messaging/relay.service';
import { Metrics } from '../../src/observability/metrics';
import { CatalogService } from '../../src/permissions/catalog.service';
import { PasswordService } from '../../src/crypto/password.service';
import { Secret } from '../../src/common/sensitive/secret';
import { appUrl, ownerUrl, rawClient } from './db';
import { Stubs, type StubPerson, type StubTenant } from './stubs';
import { waitFor } from './wait';

/**
 * The whole service against the test PostgreSQL and RabbitMQ, with People and
 * Organization as contract stubs. The relay does NOT run on a timer here:
 * a test drains it when it wants, so it can read a delivery request before it
 * is published and deleted.
 */
export const OPERATOR_CREDENTIAL = 'operator-credential-for-tests-0123456789';

/** The token endpoint as callers name it: every client assertion's `aud`. */
export const TOKEN_ENDPOINT_URL = 'http://auth-service:8083/internal/v1/oauth/token';

/**
 * A registered calling service, `organization`, whose private key the tests
 * hold so they can sign client assertions. Generated once: 3072-bit RSA is slow.
 */
let client: { id: string; kid: string; privateKey: KeyObject; publicPem: string } | undefined;
export function testClient() {
  if (!client) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
    client = { id: 'organization', kid: 'k1', privateKey, publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
  }
  return client;
}

export function testEnv(over: Record<string, string> = {}): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'auth-keys-'));
  const pem = generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  writeFileSync(join(dir, 'k-1.pem'), pem);
  const clients = mkdtempSync(join(tmpdir(), 'auth-clients-'));
  writeFileSync(join(clients, `${testClient().id}.${testClient().kid}.pem`), testClient().publicPem);
  // The same key also stands in for Platform Subscription, which calls owner provisioning.
  writeFileSync(join(clients, `platform-subscription.${testClient().kid}.pem`), testClient().publicPem);
  // And for Scheduling and Catalog, whose grants 014 added.
  writeFileSync(join(clients, `scheduling.${testClient().kid}.pem`), testClient().publicPem);
  writeFileSync(join(clients, `catalog.${testClient().kid}.pem`), testClient().publicPem);
  return {
    AUTH_SERVICE_CLIENTS_DIR: clients,
    AUTH_TOKEN_ENDPOINT_URL: TOKEN_ENDPOINT_URL,
    DATABASE_URL: 'postgres://auth_app:x@127.0.0.1:1/auth',
    MIGRATION_DATABASE_URL: 'postgres://auth_owner:x@127.0.0.1:1/auth',
    BROKER_URL: 'amqp://virtue:virtue@127.0.0.1:1',
    PEOPLE_BASE_URL: 'http://127.0.0.1:1',
    ORGANIZATION_BASE_URL: 'http://127.0.0.1:1',
    AUTH_SIGNING_KEYS_DIR: dir,
    AUTH_SIGNING_KID: 'k-1',
    AUTH_OUTBOX_KEY: randomBytes(32).toString('base64'),
    AUTH_OPERATOR_TOTP_KEY: randomBytes(32).toString('base64'),
    AUTH_OPERATOR_CREDENTIAL: OPERATOR_CREDENTIAL,
    ...over,
  };
}

export const urlOf = (app: INestApplication, path: string) =>
  `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}${path}`;

export interface Gym {
  tenant: StubTenant;
  owner: StubPerson;
}

/** The running service's providers a test reaches for directly. */
export interface Handles {
  readonly broker: Broker;
  readonly db: TenantTransaction;
  readonly relay: Relay;
  readonly metrics: Metrics;
  readonly tokens: SessionTokens;
  readonly operatorTokens: OperatorTokens;
  readonly keys: SigningKeys;
  readonly cipher: OutboxCipher;
  readonly password: PasswordService;
  readonly catalog: CatalogService;
  readonly recovery: RecoveryService;
}

export function handles(core: INestApplicationContext, l: Listeners): Handles {
  return {
    broker: core.get(Broker),
    db: core.get(TenantTransaction),
    relay: core.get(Relay),
    metrics: core.get(Metrics),
    tokens: core.get(SessionTokens),
    operatorTokens: core.get(OperatorTokens),
    keys: core.get(SigningKeys),
    cipher: core.get(OutboxCipher),
    password: core.get(PasswordService),
    catalog: l.application.get(CatalogService),
    recovery: l.application.get(RecoveryService),
  };
}

/** Core and listeners on free ports, as main.ts starts them. */
export async function boot(env: NodeJS.ProcessEnv, ports = { application: 0, operator: 0, management: 0 }) {
  const core = await createCore(env);
  const l = await serve(core, ports);
  return { core, l, w: handles(core, l), close: () => shutdown(core, l) };
}

export class RunningService {
  private constructor(
    private core: INestApplicationContext,
    public l: Listeners,
    readonly stubs: Stubs,
    readonly owner: Client,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    this.w = handles(core, l);
  }

  w: Handles;

  /** `prepareKeys` may add files to the signing-keys directory before the keys load. */
  static async start(over: Record<string, string> = {}, prepareKeys?: (dir: string) => void): Promise<RunningService> {
    const stubs = await Stubs.start();
    const env = testEnv({
      DATABASE_URL: appUrl(),
      BROKER_URL: process.env.TEST_AMQP_URL!,
      PEOPLE_BASE_URL: stubs.peopleUrl,
      ORGANIZATION_BASE_URL: stubs.organizationUrl,
      DEPENDENCY_TIMEOUT_MS: '300',
      // An hour: in effect the relay never runs on its own; tests drain it.
      RELAY_INTERVAL_MS: '3600000',
      ...over,
    });
    prepareKeys?.(env.AUTH_SIGNING_KEYS_DIR!);
    const { core, l, w } = await boot(env);
    await waitFor(() => w.broker.isConnected, 10_000, 'broker');
    const svc = new RunningService(core, l, stubs, await rawClient(ownerUrl()), env);
    // People and Organization refuse any caller without a service token this
    // service signed - so every test proves its outbound calls carry one.
    // Through svc.w, so a restart's reloaded keys are the ones checked.
    stubs.publicKey = (kid) => svc.w.keys.publicKey(kid);
    return svc;
  }

  /** What this service runs with - a command run beside it takes the same. */
  get configuration(): NodeJS.ProcessEnv {
    return this.env;
  }

  get keysDir(): string {
    return this.env.AUTH_SIGNING_KEYS_DIR!;
  }

  /**
   * A configuration deploy: stop, re-read configuration and keys, start again
   * with the application on the SAME port, so a verifier keeps its JWKS URL.
   */
  async restart(over: Record<string, string> = {}): Promise<void> {
    const port = (this.l.application.getHttpServer().address() as AddressInfo).port;
    await this.stopListening();
    await this.core.close();
    Object.assign(this.env, over);
    const { core, l, w } = await boot(this.env, { application: port, operator: 0, management: 0 });
    [this.core, this.l, this.w] = [core, l, w];
    await waitFor(() => w.broker.isConnected, 10_000, 'broker');
    this.listening = true;
  }

  private listening = true;

  /** Closes the three listeners - this service becomes unreachable. Idempotent. */
  async stopListening(): Promise<void> {
    if (!this.listening) return;
    this.listening = false;
    for (const s of Object.values(this.l)) await s.close();
  }

  async close(): Promise<void> {
    await this.stopListening();
    await this.core.close();
    await this.stubs.stop();
    await this.owner.end();
  }

  /** A provisioned-to-step-3 gym: tenant in Organization, active owner in People. */
  gym(): Gym {
    const tenant = this.stubs.addTenant({ provisioningState: 'OWNER_PENDING' });
    return { tenant, owner: this.stubs.addStaff(tenant.tenantId) };
  }

  api(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.call(this.l.application, path, init);
  }

  operator(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.call(this.l.operator, path, {
      ...init,
      headers: { 'x-operator-credential': OPERATOR_CREDENTIAL, ...init.headers },
    });
  }

  provisionOwner(gym: Gym, displayName = 'Ana Ruiz'): Promise<Response> {
    return this.provisionOwnerWith(gym, {}, displayName);
  }

  provisionOwnerWith(gym: Gym, headers: Record<string, string>, displayName = 'Ana Ruiz'): Promise<Response> {
    return this.operator(`/operator/v1/tenants/${gym.tenant.tenantId}/owner`, {
      method: 'PUT',
      body: { staffId: gym.owner.staffId, email: gym.owner.email, displayName },
      headers,
    });
  }

  /** Delivery requests waiting for this tenant, decrypted - a privileged read only a test makes. */
  async pendingDeliveries(tenantId: string): Promise<DeliveryPayload[]> {
    const { rows } = await this.owner.query(
      'SELECT id, ciphertext, iv, auth_tag FROM delivery_outbox WHERE tenant_id = $1 ORDER BY occurred_at',
      [tenantId],
    );
    return rows.map((r) =>
      JSON.parse(this.w.cipher.open({ ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag }, r.id)),
    );
  }

  /** The capability in the newest ACTIVATION or PASSWORD_RECOVERY request for this tenant. */
  async latestCapability(tenantId: string): Promise<string> {
    const withCap = (await this.pendingDeliveries(tenantId)).filter((d) => d.capability);
    if (!withCap.length) throw new Error('no capability-bearing delivery request pending');
    return withCap[withCap.length - 1].capability!;
  }

  async notices(tenantId: string, eventType?: string): Promise<Array<{ eventType: string; payload: Record<string, unknown>; actorType: string }>> {
    const { rows } = await this.owner.query(
      `SELECT payload FROM outbox WHERE tenant_id = $1 ${eventType ? 'AND event_type = $2' : ''} ORDER BY occurred_at`,
      eventType ? [tenantId, eventType] : [tenantId],
    );
    return rows.map((r) => r.payload);
  }

  /** Provision an owner and activate them with `secret`. */
  async activatedOwner(secret = `correct horse ${randomUUID()}`): Promise<Gym & { secret: string }> {
    const gym = this.gym();
    const res = await this.provisionOwner(gym);
    if (res.status !== 200) throw new Error(`provisioning answered ${res.status}`);
    const capability = await this.latestCapability(gym.tenant.tenantId);
    const redeemed = await this.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, capability, email: gym.owner.email, secret },
    });
    if (redeemed.status !== 204) throw new Error(`redemption answered ${redeemed.status}`);
    // Organization's step 5: the owner is recorded and the gym becomes usable.
    gym.tenant.provisioningState = 'COMPLETE';
    return { ...gym, secret };
  }

  signIn(gym: Gym, password: string, email = gym.owner.email, tenantSlug = gym.tenant.slug): Promise<Response> {
    return this.api('/api/v1/auth/sign-in', { method: 'POST', body: { tenantSlug, email, password } });
  }

  /** Signs in and returns the pair, failing loudly if refused. */
  async session(gym: Gym, password: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const res = await this.signIn(gym, password);
    if (res.status !== 200) throw new Error(`sign-in answered ${res.status}`);
    return (await res.json()) as { accessToken: string; refreshToken: string; expiresIn: number };
  }

  /** An access token for `gym`'s owner carrying exactly `perms` - for permission checks. */
  token(gym: Gym, perms: readonly string[]): Promise<string> {
    return this.w.tokens.issue({ tenantId: gym.tenant.tenantId, userId: gym.owner.userId, staffId: gym.owner.staffId!, perms });
  }

  /** A call to the application port with a bearer token. */
  authed(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    return this.api(path, { ...init, headers: { authorization: `Bearer ${token}` } });
  }

  /** Another employee of `gym`, known to People, with a credential and `secret` already set. */
  async employee(gym: Gym, secret = `employee secret ${randomUUID()}`): Promise<Gym & { secret: string }> {
    const person = this.stubs.addStaff(gym.tenant.tenantId);
    await this.owner.query('INSERT INTO credentials (tenant_id, user_id, staff_id, password_hash) VALUES ($1, $2, $3, $4)', [
      gym.tenant.tenantId,
      person.userId,
      person.staffId,
      await this.w.password.hash(new Secret(secret)),
    ]);
    return { tenant: gym.tenant, owner: person, secret };
  }

  /** Requests recovery and waits for the work behind the 202 to finish. */
  async recover(gym: Gym, email = gym.owner.email, tenantSlug = gym.tenant.slug): Promise<Response> {
    const res = await this.api('/api/v1/auth/recovery', { method: 'POST', body: { tenantSlug, email } });
    await this.w.recovery.drained();
    return res;
  }

  changeSecret(accessToken: string, body: { currentSecret: string; newSecret: string; email: string }): Promise<Response> {
    return this.authed(accessToken, '/api/v1/auth/secret/change', { method: 'POST', body });
  }

  refresh(refreshToken: string): Promise<Response> {
    return this.api('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken } });
  }

  revoke(refreshToken: string): Promise<Response> {
    return this.api('/api/v1/auth/revoke', { method: 'POST', body: { refreshToken } });
  }

  private call(app: INestApplication, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response> {
    return fetch(urlOf(app, path), {
      method: init.method ?? 'GET',
      headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
    });
  }
}
