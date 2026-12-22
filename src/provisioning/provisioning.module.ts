import { Module } from '@nestjs/common';
import { CredentialsModule } from '../sign-in/credentials.module';
import { ProvisioningService } from './provisioning.service';

@Module({
  imports: [CredentialsModule],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}
