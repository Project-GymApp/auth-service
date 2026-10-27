import { asSystem } from '../persistence/db';

/**
 * The permission catalog, read once and cached (research R-013). It changes
 * only by migration, so a restart is the refresh. Loaded on start when the
 * database is up, otherwise on first use - the service starts with its
 * database down and reports not ready until it returns (FR-095).
 */
export class Catalog {
  private codes?: readonly string[];

  async refresh(): Promise<readonly string[]> {
    const { rows } = await asSystem((tx) => tx.query<{ code: string }>('SELECT code FROM permissions ORDER BY code'));
    this.codes = Object.freeze(rows.map((r) => r.code));
    return this.codes;
  }

  async all(): Promise<readonly string[]> {
    return this.codes ?? this.refresh();
  }

  async has(code: string): Promise<boolean> {
    return (await this.all()).includes(code);
  }
}
