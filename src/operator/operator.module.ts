import { Module } from '@nestjs/common';
import { OwnerController } from './owner.controller';
import { ProvisioningModule } from './provisioning.module';

/** Provisioning step 4. Served on the operator listener, 9083, and nowhere else (research R-014). */
@Module({
  imports: [ProvisioningModule],
  controllers: [OwnerController],
})
export class OperatorModule {}
