import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { RolesModule } from '../roles/roles.module';
import { CredentialsModule } from '../sign-in/credentials.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AuthorizationController } from './authorization.controller';
import { AuthorizationService } from './authorization.service';

@Module({
  imports: [CredentialsModule, PermissionsModule, RolesModule],
  controllers: [AccessController, AssignmentsController, AuthorizationController],
  providers: [AccessService, AssignmentsService, AuthorizationService],
})
export class StaffModule {}
