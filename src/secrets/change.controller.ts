import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { RequiresSession } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';
import { EmailAddress } from '../common/sensitive/email-address';
import { Secret } from '../common/sensitive/secret';
import type { TokenResponse } from '../sessions/interfaces/token-response.interface';
import { toTokenResponse } from '../sessions/token-response';
import { ChangeService } from './change.service';
import { ChangeSecretDto } from './dto/change-secret.dto';

/**
 * POST /api/v1/auth/secret/change - the session's own subject only. Answers a fresh pair: the caller stays signed in, every other
 * session of theirs stops renewing.
 */
@Controller('api/v1/auth/secret')
export class ChangeController {
  constructor(private readonly changes: ChangeService) {}

  @Post('change')
  @HttpCode(200)
  @RequiresSession()
  async change(
    @Req() req: AuthenticatedRequest,
    @Body() body: ChangeSecretDto,
  ): Promise<TokenResponse> {
    const pair = await this.changes.change(req.auth, {
      currentSecret: new Secret(body.currentSecret),
      newSecret: new Secret(body.newSecret),
      email: new EmailAddress(body.email),
    });
    return toTokenResponse(pair);
  }
}
