import { Controller, Get } from '@nestjs/common';
import { RequiresSession } from '../../security/permission.guard';
import { Catalog } from '../../domain/catalog';

/**
 * The platform catalog, readable by any session (FR-089). There is no write
 * route, and the application's database role could not honour one (SC-022).
 */
@Controller('api/v1/permissions')
export class CatalogController {
  constructor(private readonly catalog: Catalog) {}

  @Get()
  @RequiresSession()
  async list(): Promise<{ items: Array<{ code: string; module: string; name: string; description: string }>; nextCursor: null }> {
    const items = (await this.catalog.list()).map(({ code, module, name, description }) => ({ code, module, name, description }));
    return { items, nextCursor: null };
  }
}
