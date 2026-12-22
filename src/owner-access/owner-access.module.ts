import { Module } from '@nestjs/common';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { OwnerAccessController } from './owner-access.controller';

@Module({
  imports: [ProvisioningModule],
  controllers: [OwnerAccessController],
})
export class OwnerAccessModule {}
