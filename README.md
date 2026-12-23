# Virtue Auth Service

The only place credential material exists. It issues every session the platform trusts. It also
owns the authorization model (roles, their composition from the platform catalog, assignments and
direct grants) and runs step 4 of tenant provisioning.

It holds **no personal data**: no name, no login identifier, no address. Addresses and display names
pass through it for one message and are gone.

Specification: `specs/004-auth-service` in the Virtue SaaS repository: `spec.md`, `plan.md`,
`research.md` (R-001 to R-017), `data-model.md`, `contracts/README.md`, `quickstart.md`.

## Architecture

NestJS 11 on Node 24 · PostgreSQL through TypeORM (own `DataSource`, no `@nestjs/typeorm`) ·
RabbitMQ through `amqplib` · People and Organization through `@nestjs/axios` · `jose` for RS256 ·
`@nestjs/config` and `class-validator` for configuration, request bodies, consumed answers, token
claims and broker messages (`parseAs`) · `@nestjs/terminus` for health · `argon2` for passwords ·
`node:crypto` for token hashing and the outbox cipher.

| Port | Surface |
|---|---|
| `8083` | `/api/v1/**`: sign-in family, a client's registration (`/auth/registration/state`, `/auth/registration`, 017), roles, assignments, catalog, authorization view · `/internal/v1/.well-known/jwks.json` (C13) · `/internal/v1/oauth/token`: service credentials for internal calls (C21) |
| `9083` | `/operator/v1/**`: provisioning step 4, behind the server's static credential · the console's entrance and Virtue's operators (015), behind an operator's own session. Mounted on this port only, refused to any staff, client or service token |
| `8183` | `/health/live`, `/health/ready` (own database only), `/metrics` |

Each port is its own Nest application over one shared core (`core.module.ts`, a standalone
application context): configuration, the data source, keys, clients, broker, relay and metrics exist once.
`app.ts` decides which feature modules each listener imports, so the operator module is never
mounted on 8083.

```text
src/
  main.ts           core, then the three listeners; listeners close before the core
  app.ts            createCore(), serve(): which modules each port imports (R-014)
  core.module.ts    CoreModule (config, database, crypto, clients, messaging, observability)
  shared.module.ts  SharedModule, which hands the core's instances to each listener
  sign-in/          sign-in, credentials, lockout
  sessions/         renewal and sign-out; the refresh token's whole life
  recovery/         recovery requests
  secrets/          activation and recovery redemption, self-service change, capabilities
  registration/     a client who registers online opens the link and chooses a password (017)
  roles/            roles and their composition, the protected role
  staff/            assignments, direct grants, the authorization view (C12)
  permissions/      the catalog (cached), effective permissions
  service-credentials/  C21 token endpoint, the client registry, the grants table
  owner-access/     owner access for self sign-up (C32)
  jwks/             C13
  provisioning/     provisioning step 4 - imported by the 9083 listener only
  operators/        Virtue's operators: entrance with password and phone code, session, links, who is one,
                    and the server's command - imported by the 9083 listener only
  health/           Terminus liveness and readiness (own database only), /metrics - 8183
  common/           errors and ApiErrorFilter, validation (ValidationPipe, parseAs), guards and
                    @RequiresPermission, origin rate limit; sensitive/ (Secret, Capability,
                    RefreshToken, EmailAddress - redact on every serialisation)
  config/           AppConfig - every variable validated at start, named but never echoed
  database/         TenantTransaction (run/system), the data source, naming strategy, migrate.ts;
                    migrations/ (sql/ carries the SQL: table and its row-level-security policy
                    always in one file)
  crypto/           Argon2id passwords, opaque tokens, RS256 signing keys and sessions, service
                    tokens, the outbox cipher
  messaging/        notice outbox, encrypted delivery outbox, relay, consumers, broker topology
  clients/          People C1, C4 · Organization C7, C7a, C18 over HttpService - 2 s, no retries,
                    answers read through dto/
  observability/    structured logs, metrics with a tenant label, correlation
openapi/auth.yaml   the published contract; tests/contract/openapi-conformance.spec.ts holds code to it
```

Each feature folder follows Virtue SaaS `specs/011-nestjs-refactor/contracts/service-template.md`:
one building block per file, DTOs in `dto/`, entities in `entities/`, exported types in
`interfaces/`. `tests/architecture/structure.spec.ts` holds it.

### Persistence

Every unit of work runs through `TenantTransaction`: `run(tenantId, em => ...)` opens a transaction
whose first statement fixes the gym (`set_config('virtue.tenant_id', ..., true)`); `system(em => ...)`
fixes none, so it reaches only `outbox`, `delivery_outbox` and `permissions`. Repositories and query
builders come only from that `em`; nothing injects a repository or touches `DataSource` outside
`src/database/` (`tests/architecture/db-access.spec.ts`). Hand-written SQL remains in two places:
readiness and effective permissions. Renewal rotates under a row lock
(`pessimistic_write`); the relay picks with `skip_locked`.

`pnpm migrate` runs the TypeORM migrations in `src/database/migrations/` as the owner, each carrying
its SQL file from `sql/` unchanged; history is TypeORM's `migrations` table.

## What this service must never have

A change that introduces any of these is wrong, however convenient:

1. **A database connection, repository or query obtained outside `TenantTransaction`.** The data
   source is not exported. ESLint and `tests/architecture/db-access.spec.ts` enforce it.
2. **`BYPASSRLS`, a security-definer lookup, or `DELETE` on any table but `credentials`,
   `delivery_outbox` and `client_assertions`** (used service-assertion ids, dropped once expired - not
   history). `tests/isolation/database-role.spec.ts` asserts it.
3. **A stored email address, a stored display name, a plaintext capability or token, or a logged
   secret.** `tests/secrets/` searches every log line, metric, row, broker message and outbound body.
4. **An operation that sets another person's secret, deletes a role, reads a stored hash, or writes
   the catalog.** `tests/architecture/no-set-other-secret.spec.ts` checks the first;
   `tests/integration/roles.spec.ts` shows the catalog is read-only down to the database grant.
5. **A second ORM, an injected repository, a cache, Redis, a job library or a processed-events
   table.** ESLint refuses the imports.

## Reasons the code does not show

The code carries no comments (constitution, Principle X). What a change here could break without noticing:

- **Every sign-in refusal costs the same.** Exactly one Argon2 verification per request, against the stored hash or a decoy made at startup with the same options, and never before a fixed floor (`REFUSAL_FLOOR_MS`). A path slower than the floor is not hidden: raise it if `tests/enumeration` drifts.
- **Recovery runs after its `202` is sent,** so the answer is identical in content, status and time whether or not the address is registered.
- **The credential row is locked before counting** recovery requests, and the role row before counting holders of the protected role: two requests at once cannot both slip under the limit, nor remove the last two holders.
- **Renewal asks People and Organization before rotating,** so an outage does not consume the person's token. The token is checked again once the row lock is held: concurrent renewals have one winner.
- **Wrong current passwords count towards the lockout** when changing a password, so a stolen session cannot be used to guess it.
- **Redeeming a link also requires the person's address.** A forwarded link alone is not enough. Of two redemptions at once, one wins.
- **Without the replay check no service token is issued.** Each client assertion's `jti` is kept until it expires.
- **Whoever changes an operator is checked again under one lock and is never the one affected,** so an active operator always remains without counting them.
- **The operator port refuses any request carrying an `Authorization` header.** Its own credential is compared by hash, in constant time.
- **The outbox relay takes the rows with fewest attempts first.** One sealed under a retired key never succeeds and must not hold back new ones.
- **Secret material lives only in the redacting types** (`src/common/sensitive/`); reaching a value takes a call to `reveal()`.
- **Known limits:** the per-origin recovery rate is in memory, per instance and reset by a deploy; People and Organization are asked while the enrolment consumer's transaction is open; nobody is told when a client also becomes staff.

## Local development

```bash
pnpm install
docker compose up -d          # PostgreSQL on 5435, RabbitMQ on 5672
cp .env.example .env          # then fill AUTH_OUTBOX_KEY, AUTH_OPERATOR_TOTP_KEY and AUTH_OPERATOR_CREDENTIAL
pnpm dev:keys                 # keys/dev-1.pem, 3072-bit RSA
pnpm migrate
pnpm dev:stubs                # People and Organization stubs on 18082 / 18081
pnpm start:dev
```

Tests start PostgreSQL and RabbitMQ with Testcontainers. On Windows with Docker Desktop that
negotiation fails (002's isolation-pattern note), so start PostgreSQL yourself and point the
tests at it and at a vhost of the platform broker:

```bash
TEST_DB_URL=postgres://auth_owner:owner_password@127.0.0.1:55434/auth TEST_AMQP_URL=amqp://virtue:virtue@127.0.0.1:5672/auth-test pnpm test
```

Never the broker's default vhost, which the running platform consumes. Virtue SaaS
`platform/README.md` creates `auth-test`.

The catalog-coverage and delivery-request tests read the Organization, People and Notification
repositories from `ORGANIZATION_REPO`, `PEOPLE_REPO` and `NOTIFICATION_REPO`. These default to the
sibling folders. A missing repository fails those tests; it never skips them.

## Virtue's operators (015)

Whoever looks after the platform enters the console with an email, a password and the code of their phone. They
belong to no gym, and their token (`typ: op+jwt`, audience `virtue-console`, 45 seconds) opens the operator ports
of Auth, Organization and Platform Subscription and nothing else. All of them can do the same.

```bash
pnpm operator:create --name "Julián Rojas" --email julian@example.com   # the first one
pnpm operator:restart --email julian@example.com                        # the only one lost their phone
```

Both run where the service runs, with its settings, and print no link: it goes by email. After that, operators
invite, restart and deactivate each other in the console, never themselves, so one always remains. Nobody is
deleted, and `operator_actions` keeps who did what.

`AUTH_OPERATOR_TOTP_KEY` seals the phone keys; see [`SECURITY.md`](SECURITY.md) before changing it.
`TRUSTED_PROXIES` names the proxies whose `X-Forwarded-For` is believed: the limits by source count by it.

## Configuration

Every variable is in `.env.example`. The service refuses to start on a missing or malformed value,
and the error names the variable, never its value. It also refuses a signing key that is absent,
not RSA, or under 3072 bits, and the same of any calling service's key.

**Service credentials (001 C21).** Every internal call in the platform authenticates its caller. This
service issues the credentials at `/internal/v1/oauth/token` and presents its own on every call to
People and Organization. Who may call what is C21's table, held in `src/service-credentials/grants.ts`
- code, so a deploy cannot widen it. A caller registers by its **public** key in
`AUTH_SERVICE_CLIENTS_DIR`; nothing secret is stored here. Rotation: `docs/operations.md`.

## Stated bounds

These are the numbers the specification left to planning. All are configuration.

| Bound | Default | Requirement |
|---|---|---|
| Lockout | 5 consecutive failures lock a credential for 15 minutes. Recovery still works and clears it | FR-008 |
| Activation link | 72 hours | FR-010 |
| Recovery link | 30 minutes | FR-010 |
| Recovery rate | 3 per credential per hour (durable); 20 per origin per hour, **per instance** | FR-015 |
| Registration link | 24 hours, one use. People issues and checks it (C39, C40); nothing of it is stored here | 017 |
| Accepted secret | 12–128 characters, no composition rules | FR-020 |
| Access token | 10 minutes. It is also the longest a removed permission, a suspended gym or a deactivated employee keeps working | FR-032, FR-038 |
| Operator session | 12 hours, or 30 minutes unused. Restarting or deactivating someone ends theirs; an open console is out within a minute | 015 FR-019 |
| Entering as an operator | 5 failures lock the account 15 minutes; 30 attempts an hour per source | 015 FR-018 |
| Refresh token | 12 hours from sign-in. Renewal does not extend it | FR-033 |
| Consumed calls | 2 s, no retries | R-016 |

Operations, including the three-deploy key rotation: [`docs/operations.md`](docs/operations.md).
Where this differs from 002's isolation pattern: [`docs/isolation-pattern-notes.md`](docs/isolation-pattern-notes.md).
What the deployment must provide: [`SECURITY.md`](SECURITY.md).
