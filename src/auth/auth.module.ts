import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { ChangeController } from './change.controller';
import { ChangeService } from './change.service';
import { RecoveryController } from './recovery.controller';
import { RecoveryService } from './recovery.service';
import { RedemptionService } from './redemption.service';
import { SecretController } from './secret.controller';
import { SessionController } from './session.controller';
import { SessionsService } from './sessions.service';
import { SignInService } from './sign-in.service';

/** Sign-in, renewal, sign-out, activation and recovery, self-service change. */
@Module({
  imports: [PermissionsModule],
  controllers: [SessionController, SecretController, RecoveryController, ChangeController],
  providers: [SignInService, SessionsService, RedemptionService, RecoveryService, ChangeService],
})
export class AuthModule {}
