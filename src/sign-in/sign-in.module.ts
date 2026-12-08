import { Module } from '@nestjs/common';
import { SessionsModule } from '../sessions/sessions.module';
import { CredentialsModule } from './credentials.module';
import { SignInController } from './sign-in.controller';
import { SignInService } from './sign-in.service';

@Module({
  imports: [CredentialsModule, SessionsModule],
  controllers: [SignInController],
  providers: [SignInService],
})
export class SignInModule {}
