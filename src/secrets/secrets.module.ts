import { Module } from '@nestjs/common';
import { SessionsModule } from '../sessions/sessions.module';
import { CredentialsModule } from '../sign-in/credentials.module';
import { ChangeController } from './change.controller';
import { ChangeService } from './change.service';
import { RedemptionService } from './redemption.service';
import { SecretController } from './secret.controller';

/** Setting a secret: through an activation or recovery capability, or by the signed-in person themselves. */
@Module({
  imports: [CredentialsModule, SessionsModule],
  controllers: [SecretController, ChangeController],
  providers: [RedemptionService, ChangeService],
})
export class SecretsModule {}
