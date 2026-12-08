import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import type { CatalogEntry } from './interfaces/catalog-entry.interface';

/**
 * The permission catalog, read once and cached (research R-013). It changes
 * only by migration, so a restart is the refresh. Loaded on start when the
 * database is up, otherwise on first use - the service starts with its
 * database down and reports not ready until it returns (FR-095).
 *
 * Read-only by grant: the application role holds SELECT and nothing else on
 * `permissions`, so no tenant operation can alter it (SC-022).
 */
@Injectable()
export class CatalogService implements OnApplicationBootstrap {
  private entries?: readonly CatalogEntry[];

  constructor(private readonly db: TenantTransaction) {}

  async onApplicationBootstrap(): Promise<void> {
    // A database down at start is not fatal: readiness reports it and the
    // catalog loads on first use.
    await this.refresh().catch((err) => new Logger('catalog').warn('catalog not loaded at start', { failureClass: errorCode(err) }));
  }

  async refresh(): Promise<readonly CatalogEntry[]> {
    const rows = await this.db.system((em) =>
      em.query<CatalogEntry[]>('SELECT id, code, module, name, description FROM permissions ORDER BY code'),
    );
    this.entries = Object.freeze(rows);
    return this.entries;
  }

  async list(): Promise<readonly CatalogEntry[]> {
    return this.entries ?? this.refresh();
  }

  async all(): Promise<readonly string[]> {
    return (await this.list()).map((e) => e.code);
  }

  async has(code: string): Promise<boolean> {
    return (await this.all()).includes(code);
  }

  /** The ids of `codes`, or the codes that are not in the catalog. */
  async resolve(codes: readonly string[]): Promise<{ ids: string[]; unknown: string[] }> {
    const byCode = new Map((await this.list()).map((e) => [e.code, e.id]));
    const unknown = codes.filter((c) => !byCode.has(c));
    return { ids: codes.filter((c) => byCode.has(c)).map((c) => byCode.get(c)!), unknown };
  }
}
