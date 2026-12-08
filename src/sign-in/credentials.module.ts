import { Module } from '@nestjs/common';
import { CredentialsService } from './credentials.service';
import { LockoutService } from './lockout.service';

/**
 * Credentials and their lockout, shared by sign-in, the secret flows,
 * provisioning and staff. No controllers: provisioning imports it on the
 * operator listener, which must serve nothing else.
 */
@Module({
  providers: [CredentialsService, LockoutService],
  exports: [CredentialsService, LockoutService],
})
export class CredentialsModule {}
