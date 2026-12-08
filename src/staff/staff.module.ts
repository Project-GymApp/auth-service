import { Module } from '@nestjs/common';
import { PermissionsModule } from '../permissions/permissions.module';
import { RolesModule } from '../roles/roles.module';
import { CredentialsModule } from '../sign-in/credentials.module';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AuthorizationController } from './authorization.controller';
import { AuthorizationService } from './authorization.service';

/** An employee's roles and direct grants, and why they hold what they hold (C12). */
@Module({
  imports: [CredentialsModule, PermissionsModule, RolesModule],
  controllers: [AssignmentsController, AuthorizationController],
  providers: [AssignmentsService, AuthorizationService],
})
export class StaffModule {}
