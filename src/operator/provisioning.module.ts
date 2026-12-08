import { Module } from '@nestjs/common';
import { CredentialsModule } from '../sign-in/credentials.module';
import { ProvisioningService } from './provisioning.service';

/** Provisioning step 4's logic, shared by the operator surface and the service-token one (C32). */
@Module({
  imports: [CredentialsModule],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}
