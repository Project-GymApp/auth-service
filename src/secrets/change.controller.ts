import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { RequiresSession } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/guards/session.guard';
import { EmailAddress, Secret } from '../common/sensitive';
import type { TokenResponse } from '../sessions/interfaces/token-response.interface';
import { toTokenResponse } from '../sessions/token-response';
import { ChangeService } from './change.service';
import { ChangeSecretDto } from './dto/change-secret.dto';

/**
 * POST /api/v1/auth/secret/change - the session's own subject only (FR-018,
 * FR-019). Answers a fresh pair: the caller stays signed in, every other
 * session of theirs stops renewing (research R-015).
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
