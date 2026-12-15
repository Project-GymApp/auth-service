import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { RequiresEitherSession } from '../common/guards/either-session.guard';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import type { Session } from '../common/interfaces/session.interface';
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
  @RequiresEitherSession()
  async change(
    @Req() req: { auth?: Session; client?: ClientSession },
    @Body() body: ChangeSecretDto,
  ): Promise<TokenResponse> {
    // A staff session, or a client one (013 US4): the subject is the session's own.
    const subject = req.auth
      ? { tenantId: req.auth.tenantId, userId: req.auth.userId, staffId: req.auth.staffId }
      : { tenantId: req.client!.tenantId, userId: req.client!.userId, clientId: req.client!.clientId };
    const pair = await this.changes.change(subject, {
      currentSecret: new Secret(body.currentSecret),
      newSecret: new Secret(body.newSecret),
      email: new EmailAddress(body.email),
    });
    return toTokenResponse(pair);
  }
}
