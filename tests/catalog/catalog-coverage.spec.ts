import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Client } from 'pg';
import { ownerUrl, rawClient } from '../support/db';

/**
 * Every permission code Organization, People, Catalog and Billing check
 * is in this service's catalog. A code they enforce that the catalog lacks
 * could never be granted, so the operation behind it would be unreachable for
 * everyone - including the owner.
 *
 * The sources are read from ORGANIZATION_REPO, PEOPLE_REPO, CATALOG_REPO, BILLING_REPO, REPORTING_REPO and SCHEDULING_REPO (CI checks them
 * out; locally they default to the sibling folders). A missing repository
 * FAILS this test. It is never skipped: a silent skip is how the check would
 * stop happening.
 */
const REPOS = {
  organization: process.env.ORGANIZATION_REPO ?? resolve(__dirname, '..', '..', '..', 'organization-service'),
  people: process.env.PEOPLE_REPO ?? resolve(__dirname, '..', '..', '..', 'people-service'),
  catalog: process.env.CATALOG_REPO ?? resolve(__dirname, '..', '..', '..', 'catalog-service'),
  billing: process.env.BILLING_REPO ?? resolve(__dirname, '..', '..', '..', 'membership-billing-service'),
  reporting: process.env.REPORTING_REPO ?? resolve(__dirname, '..', '..', '..', 'reporting-service'),
  scheduling: process.env.SCHEDULING_REPO ?? resolve(__dirname, '..', '..', '..', 'scheduling-service'),
};

function find(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return entry === 'test' || entry === 'target' ? [] : find(full, name);
    return entry === name ? [full] : [];
  });
}

/** A Nest service's `@RequiresPermission('module.action', ...)` codes (Catalog onward; Billing accepts any of several; Scheduling's `sessions.read.own` has three segments). */
function nestCodesIn(repo: string): string[] {
  const src = join(repo, 'src');
  if (!existsSync(src)) throw new Error(`${repo} has no src - set CATALOG_REPO / BILLING_REPO / SCHEDULING_REPO to the checkout`);
  const all = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
    const full = join(dir, e);
    return statSync(full).isDirectory() ? all(full) : e.endsWith('.ts') ? [full] : [];
  });
  return all(src).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/RequiresPermission\(([^)]*)\)/g)]
    .flatMap((m) => [...m[1].matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/g)].map((c) => c[1])));
}

/** Reporting checks codes per figure from one table, `src/common/permissions.ts`. */
function reportingCodesIn(repo: string): string[] {
  const file = join(repo, 'src', 'common', 'permissions.ts');
  if (!existsSync(file)) throw new Error(`${repo} has no src/common/permissions.ts - set REPORTING_REPO to the checkout`);
  const table = readFileSync(file, 'utf8').split('export const FIGURES')[1]?.split('} as const')[0] ?? '';
  return [...new Set([...table.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]))];
}

/** The string constants of a Permissions.java - `"module.action"` literals. */
function codesIn(repo: string): string[] {
  if (repo === REPOS.reporting) return reportingCodesIn(repo);
  if (repo === REPOS.catalog || repo === REPOS.billing || repo === REPOS.scheduling) return nestCodesIn(repo);
  const src = join(repo, 'src', 'main');
  if (!existsSync(src)) throw new Error(`${repo} has no src/main - set ORGANIZATION_REPO / PEOPLE_REPO to the checkouts`);
  const files = find(src, 'Permissions.java');
  if (files.length !== 1) throw new Error(`expected one Permissions.java under ${src}, found ${files.length}`);
  return [...readFileSync(files[0], 'utf8').matchAll(/"([a-z_]+\.[a-z_]+)"/g)].map((m) => m[1]);
}

describe('catalog coverage', () => {
  let owner: Client;
  let catalog: Set<string>;

  beforeAll(async () => {
    owner = await rawClient(ownerUrl());
    catalog = new Set((await owner.query<{ code: string }>('SELECT code FROM permissions')).rows.map((r) => r.code));
  });

  afterAll(() => owner.end());

  it.each(Object.entries(REPOS))('every code %s enforces is in the catalog', (_service, repo) => {
    const codes = codesIn(repo);
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((c) => !catalog.has(c))).toEqual([]);
  });

  it('a missing repository fails rather than skips', () => {
    expect(() => codesIn(resolve(__dirname, 'no-such-repository'))).toThrow(/no src\/main/);
  });
});
