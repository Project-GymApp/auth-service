import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { EmailAddress } from '../common/sensitive/email-address';
import { Secret } from '../common/sensitive/secret';
import { SessionToken } from '../common/sensitive/session-token';
import { EnterDto } from './dto/enter.dto';
import { SessionTokenDto } from './dto/session-token.dto';
import { EntranceService } from './entrance.service';
import type { RenewedSession } from './interfaces/renewed-session.interface';
import type { SessionResponse } from './interfaces/session-response.interface';
import { toSessionResponse } from './session-response';

/** The console's entrance: where an operator's session starts, continues and ends. No session required. */
@Controller('operator/v1/session')
export class EntranceController {
  constructor(private readonly entrance: EntranceService) {}

  @Post()
  @HttpCode(200)
  async enter(@Req() req: Request, @Body() body: EnterDto): Promise<SessionResponse> {
    return toSessionResponse(
      await this.entrance.enter({ email: new EmailAddress(body.email), password: new Secret(body.password), code: body.code, origin: req.ip ?? 'unknown' }),
    );
  }

  @Post('renew')
  @HttpCode(200)
  renew(@Body() body: SessionTokenDto): Promise<RenewedSession> {
    return this.entrance.renew(new SessionToken(body.sessionToken));
  }

  @Post('end')
  @HttpCode(204)
  end(@Body() body: SessionTokenDto): Promise<void> {
    return this.entrance.end(new SessionToken(body.sessionToken));
  }
}
