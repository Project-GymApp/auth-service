import { Module } from '@nestjs/common';
import { CredentialsService } from './credentials.service';
import { LockoutService } from './lockout.service';

@Module({
  providers: [CredentialsService, LockoutService],
  exports: [CredentialsService, LockoutService],
})
export class CredentialsModule {}
