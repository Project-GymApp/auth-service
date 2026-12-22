import { Module } from '@nestjs/common';
import { OwnerController } from './owner.controller';
import { ProvisioningModule } from './provisioning.module';

@Module({
  imports: [ProvisioningModule],
  controllers: [OwnerController],
})
export class OperatorModule {}
