import { Controller, Get, Param, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/guards/session.guard';
import { AuthorizationService, type AuthorizationView } from './authorization.service';

/**
 * C12 - GET /api/v1/staff/{staffId}/authorization. For the owner's
 * administration screen only: it is NOT for authorizing a request (FR-064,
 * FR-068, US10 AS-2). A service that wants to know what a caller may do reads
 * the `perms` claim of the session it was handed.
 */
@Controller('api/v1/staff')
export class AuthorizationController {
  constructor(private readonly authorization: AuthorizationService) {}

  @Get(':staffId/authorization')
  @RequiresPermission('staff_authorization.read')
  view(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string): Promise<AuthorizationView> {
    return this.authorization.view(req.auth, staffId);
  }
}
