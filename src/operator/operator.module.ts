import { Module } from '@nestjs/common';
import { OwnerController } from './owner.controller';
import { ProvisioningService } from './provisioning.service';

/** Provisioning step 4. Served on the operator listener, 9083, and nowhere else (research R-014). */
@Module({
  controllers: [OwnerController],
  providers: [ProvisioningService],
})
export class OperatorModule {}
