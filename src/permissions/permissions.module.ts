import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { EffectivePermissionsService } from './effective-permissions.service';

/** The platform permission catalog: read-only, cached, loaded at bootstrap (research R-013). */
@Module({
  controllers: [CatalogController],
  providers: [CatalogService, EffectivePermissionsService],
  exports: [CatalogService, EffectivePermissionsService],
})
export class PermissionsModule {}
