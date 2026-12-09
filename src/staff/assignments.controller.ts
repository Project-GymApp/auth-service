import { Controller, Delete, HttpCode, Param, Put, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';
import { AssignmentsService } from './assignments.service';

/**
 * Assigning roles and granting permissions to an employee. `PUT` is
 * idempotent; `DELETE` is an unassignment recorded, never a deletion.
 */
@Controller('api/v1/staff')
export class AssignmentsController {
  constructor(private readonly assignments: AssignmentsService) {}

  @Put(':staffId/roles/:roleId')
  @HttpCode(204)
  @RequiresPermission('staff_authorization.write')
  assign(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string, @Param('roleId') roleId: string): Promise<void> {
    return this.assignments.assignRole(req.auth, staffId, roleId);
  }

  @Delete(':staffId/roles/:roleId')
  @HttpCode(204)
  @RequiresPermission('staff_authorization.write')
  unassign(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string, @Param('roleId') roleId: string): Promise<void> {
    return this.assignments.removeRole(req.auth, staffId, roleId);
  }

  @Put(':staffId/permissions/:code')
  @HttpCode(204)
  @RequiresPermission('staff_authorization.write')
  grant(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string, @Param('code') code: string): Promise<void> {
    return this.assignments.grant(req.auth, staffId, code);
  }

  @Delete(':staffId/permissions/:code')
  @HttpCode(204)
  @RequiresPermission('staff_authorization.write')
  revoke(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string, @Param('code') code: string): Promise<void> {
    return this.assignments.revoke(req.auth, staffId, code);
  }
}
