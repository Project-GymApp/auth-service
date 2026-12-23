import { Module } from '@nestjs/common';
import { CredentialsModule } from '../sign-in/credentials.module';
import { RegistrationController } from './registration.controller';
import { RegistrationService } from './registration.service';

@Module({
  imports: [CredentialsModule],
  controllers: [RegistrationController],
  providers: [RegistrationService],
})
export class RegistrationModule {}
