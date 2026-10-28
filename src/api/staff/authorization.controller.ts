import { Controller, Get, Param, Req } from '@nestjs/common';
import { RequiresPermission } from '../../security/permission.guard';
import type { AuthenticatedRequest } from '../../security/session.guard';
import { Catalog } from '../../domain/catalog';
import { type AuthorizationView, authorizationView } from '../../domain/authorization-view';

/**
 * C12 - GET /api/v1/staff/{staffId}/authorization. For the owner's
 * administration screen only: it is NOT for authorizing a request (FR-064,
 * FR-068, US10 AS-2). A service that wants to know what a caller may do reads
 * the `perms` claim of the session it was handed.
 */
@Controller('api/v1/staff')
export class AuthorizationController {
  constructor(private readonly catalog: Catalog) {}

  @Get(':staffId/authorization')
  @RequiresPermission('staff_authorization.read')
  view(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string): Promise<AuthorizationView> {
    return authorizationView(req.auth, staffId, this.catalog);
  }
}
