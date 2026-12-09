# What the third service did to the isolation pattern

Read
[`organization-service/docs/isolation-pattern.md`](../../organization-service/docs/isolation-pattern.md)
and [`people-service/docs/isolation-pattern-notes.md`](../../people-service/docs/isolation-pattern-notes.md)
first.

This is the first service on a second runtime: NestJS, now on TypeORM (constitution, *Recorded platform
decisions*). So the pattern was **re-implemented, not copied**, and no shared library can span the
platform (research R-001). Equivalence rests on the same guarantees, and on the same tests with the
same names. Every divergence is listed below with the research item that justifies it.

## The five pieces

| 002's piece | Here | Divergence |
|---|---|---|
| 1. Table and policy in one migration | `src/database/migrations/sql/003_roles.sql`, `004_credentials.sql` | None. `ENABLE` + `FORCE`, `USING` + `WITH CHECK`, `NULLIF(…, '')`. |
| 2. Restricted application role | `src/database/migrations/sql/001_roles_and_grants.sql`: `auth_app`, `NOBYPASSRLS`, no owner, no superuser | **`DELETE` on two tables:** `credentials`, because FR-006 requires a credential be destroyed, and `delivery_outbox`, because a delivered request must leave nothing behind (R-009). Neither is business history; destruction is audited by event (R-010). The password reaches the migration as a bound session setting, never spliced into SQL. |
| 3. One decorated datasource | `src/database/tenant-transaction.service.ts`: `run(tenantId, work)` and `system(work)` | **No proxy.** `run()` opens one transaction on one connection with `set_config('virtue.tenant_id', $1, true)` as its first statement (R-002), and hands the work that transaction's `EntityManager`, so no repository can acquire a connection before the tenant is set, which was 002's defect. The data source is not exported, and an architecture test fails on any other route to a connection, repository or query. |
| 4. Tenant from the verified token | `src/common/guards/session.guard.ts` | **Also four routes with no session at all** (R-003). Sign-in and recovery take the tenant from the short code (C7a), redemption from the short code in the link, and renewal and sign-out from a non-secret tenant prefix inside the refresh token. Each value only *selects* which tenant's rows are searched and grants nothing. A forged one finds nothing. |
| 5. Provisioning adopts its tenant | `src/provisioning/provisioning.service.ts` | The operator names the tenant in the path, and the whole step is one `run()`. Consumers adopt the tenant from the envelope and dead-letter a message without one (R-011). There is no mid-transaction `adopt`. |

## The six tests

| 002's test | Here | Divergence |
|---|---|---|
| `RlsDirectTest` | `tests/isolation/rls-direct.spec.ts` | Adds the positive control (own tenant reads its row) and the blank-setting case. |
| `RlsWriteGuardTest` | `tests/isolation/rls-write-guard.spec.ts` | Insert, move and reach-across on all seven tables, each with its control. |
| `RlsNativeQueryTest` | *not ported* | Every query, ORM or hand-written, runs on the `EntityManager` `run()` hands out, under the policy. `rls-direct` already covers what this test guarded, and `tests/architecture/db-access.spec.ts` guards the one thing that could bypass it. |
| `SchemaAuditTest` | `tests/isolation/schema-audit.spec.ts` | Finds tables **by their `tenant_id` column**, not by a list, and requires the set to match. A new tenant-scoped table cannot be forgotten. |
| `DatabaseRoleTest` | `tests/isolation/database-role.spec.ts` | Asserts `DELETE` on exactly the two tables above, and `SELECT` only on the catalog. |
| `CrossTenantSuite` | `tests/isolation/cross-tenant.spec.ts` | **Self-enforcing:** a route the application serves without a cross-tenant case fails the suite. It also snapshots every one of the other gym's rows and requires them byte-identical after each attempt. Every case runs its own positive control. |

## Added here

- **Composite foreign keys.** Every reference to a role or a credential is
  `(tenant_id, id) → (tenant_id, id)`, so a row cannot point at another gym's role even through the
  owner. Referential actions run as the table owner and bypass row-level security. The cascade from
  `credentials` to `secret_capabilities` is safe only because the composite key keeps it within a
  tenant.
- **Tenant-led unique indexes everywhere** (003's lesson): role names, live assignments, token and
  capability hashes, one credential per person per gym.
- **Two system tables with no row-level security.** `outbox` and `delivery_outbox` are drained by a
  system actor. The schema audit exempts them by name, and only this service's own transactions
  write them.
- **A forward-only runner instead of Flyway** (R-002): about seventy lines, each file in one
  transaction, versions in `schema_migrations`.

## Same as before

Testcontainers cannot negotiate with Docker Desktop on Windows. `TEST_DB_URL` and `TEST_AMQP_URL`
skip it (R-017).
