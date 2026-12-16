import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { RequiresClientSession } from '../common/guards/client-session.guard';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import { EmailChangeConfirmDto } from './dto/email-change-confirm.dto';
import { EmailChangeDto } from './dto/email-change.dto';
import { EmailChangeService } from './email-change.service';

/**
 * A client changes their own email (013 FR-026, R-911): asked with their
 * session, confirmed with no session from the link sent to the new address.
 */
@Controller('api/v1')
export class EmailChangeController {
  constructor(private readonly changes: EmailChangeService) {}

  @Post('me/email-change')
  @HttpCode(202)
  @RequiresClientSession()
  async request(@Req() req: { client: ClientSession }, @Body() body: EmailChangeDto): Promise<Record<string, never>> {
    await this.changes.request(req.client, new EmailAddress(body.newEmail));
    return {};
  }

  @Post('auth/email-change/confirm')
  @HttpCode(204)
  async confirm(@Body() body: EmailChangeConfirmDto): Promise<void> {
    await this.changes.confirm(body.tenantSlug, new Capability(body.capability));
  }
}
