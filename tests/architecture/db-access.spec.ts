import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Outside
 * src/database/ nothing can reach the database except through the
 * EntityManager that TenantTransaction hands to a unit of work.
 */
const SRC = join(__dirname, '..', '..', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

const all = files(SRC).map((p) => ({ path: relative(SRC, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));
const outside = all.filter((f) => !f.path.startsWith('database/'));
const named = (re: RegExp, set = outside) => set.filter((f) => re.test(f.text)).map((f) => f.path).sort();

/** Files allowed to write SQL by hand, each call commented with why. */
const RAW_SQL: string[] = [
  'health/database-health.indicator.ts',
  'permissions/effective-permissions.service.ts',
].sort();

describe('architecture: database access', () => {
  it('found the source tree', () => {
    expect(outside.length).toBeGreaterThan(10);
  });

  it('never imports the driver or the ORM integration module', () => {
    expect(named(/from ['"]pg['"]|require\(['"]pg['"]\)/)).toEqual([]);
    expect(named(/@nestjs\/typeorm/, all)).toEqual([]);
  });

  it('never obtains a data source, query runner or injected repository', () => {
    expect(named(/\b(DataSource|QueryRunner|createQueryRunner|InjectRepository|InjectDataSource|InjectEntityManager)\b/)).toEqual([]);
  });

  it('takes repositories only from the unit of work it was given', () => {
    expect(named(/(?<!\bem\s*)\.(getRepository|createQueryBuilder)\(/)).toEqual([]);
  });

  it('writes SQL by hand only where allowed', () => {
    expect(named(/\.query(<[^>]*>)?\(/)).toEqual(RAW_SQL);
  });

  it('opens a transaction without a tenant only in the relay, the catalog load, the client-assertion replay check, readiness and the operators of Virtue', () => {
    expect(named(/\.system\(/)).toEqual([
      'health/database-health.indicator.ts',
      'messaging/relay.service.ts',
      // Operators belong to no gym (015 R-1102).
      'operators/access.service.ts',
      'operators/entrance.service.ts',
      'operators/operators.service.ts',
      'permissions/catalog.service.ts',
      'service-credentials/token.service.ts',
    ]);
  });

  it('builds the data source only in the database module, the migration runner and the commands', () => {
    expect(named(/new DataSource\(/, all)).toEqual(['database/database.module.ts', 'database/migrate.ts', 'database/with-database.ts']);
  });
});
