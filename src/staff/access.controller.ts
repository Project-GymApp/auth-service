import { Body, Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';
import { EmailAddress } from '../common/sensitive/email-address';
import { AccessService } from './access.service';
import { GiveAccessDto } from './dto/give-access.dto';

/**
 * POST /api/v1/staff/{staffId}/access. Repeating it is how the email is sent
 * again; it never creates a second credential.
 */
@Controller('api/v1/staff')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Post(':staffId/access')
  @HttpCode(202)
  @RequiresPermission('staff_authorization.write')
  async give(@Req() req: AuthenticatedRequest, @Param('staffId') staffId: string, @Body() body: GiveAccessDto): Promise<{ access: 'PENDING' }> {
    await this.access.give(req.auth, staffId, new EmailAddress(body.email), body.displayName);
    return { access: 'PENDING' };
  }
}
