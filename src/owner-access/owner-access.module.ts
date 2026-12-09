import { Module } from '@nestjs/common';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { OwnerAccessController } from './owner-access.controller';

/** Service-token contracts this service provides on the application port. */
@Module({
  imports: [ProvisioningModule],
  controllers: [OwnerAccessController],
})
export class OwnerAccessModule {}
