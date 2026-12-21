import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source.options';
import { TenantTransaction } from './tenant-transaction.service';

/** One unit of work for a command run beside the service, as the application role. */
export async function withDatabase<T>(url: string, work: (db: TenantTransaction) => Promise<T>): Promise<T> {
  const dataSource = await new DataSource(dataSourceOptions(url, { poolSize: 1 })).initialize();
  try {
    return await work(new TenantTransaction(dataSource));
  } finally {
    await dataSource.destroy();
  }
}
