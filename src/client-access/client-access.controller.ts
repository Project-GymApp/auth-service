import { Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';
import { ClientAccessService } from './client-access.service';
import type { PortalAccess } from './interfaces/portal-access.interface';

/**
 * A client's portal access, for staff (013 contracts/staff-access.md). Posting
 * again is how the link is sent again; it never creates a second credential.
 */
@Controller('api/v1/clients')
export class ClientAccessController {
  constructor(private readonly access: ClientAccessService) {}

  @Get(':clientId/portal-access')
  @RequiresPermission('clients.read')
  state(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string): Promise<PortalAccess> {
    return this.access.state(req.auth.tenantId, clientId);
  }

  @Post(':clientId/portal-access')
  @HttpCode(202)
  @RequiresPermission('client_access.write')
  async give(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string): Promise<Record<string, never>> {
    await this.access.give(req.auth.tenantId, clientId, req.auth.staffId);
    return {};
  }

  @Delete(':clientId/portal-access')
  @HttpCode(204)
  @RequiresPermission('client_access.write')
  withdraw(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string): Promise<void> {
    return this.access.withdrawByStaff(req.auth.tenantId, clientId, req.auth.staffId);
  }
}
