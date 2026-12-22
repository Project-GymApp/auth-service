import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { SessionController } from './session.controller';
import { SessionsService } from './sessions.service';

@Module({
  imports: [PermissionsModule],
  controllers: [SessionController],
  providers: [SessionsService],
  exports: [SessionsService],
})
export class SessionsModule {}
