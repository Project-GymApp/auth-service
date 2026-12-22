import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { EffectivePermissionsService } from './effective-permissions.service';

@Module({
  controllers: [CatalogController],
  providers: [CatalogService, EffectivePermissionsService],
  exports: [CatalogService, EffectivePermissionsService],
})
export class PermissionsModule {}
