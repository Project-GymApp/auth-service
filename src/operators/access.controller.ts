import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentOperator } from '../common/decorators/current-operator.decorator';
import { OperatorSessionGuard } from '../common/guards/operator-session.guard';
import { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import { Secret } from '../common/sensitive/secret';
import type { OperatorClaims } from '../crypto/interfaces/operator-claims.interface';
import { AccessService } from './access.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { EnrolmentDto } from './dto/enrolment.dto';
import { RecoverDto } from './dto/recover.dto';
import { RecoverPasswordDto } from './dto/recover-password.dto';
import { SetAccessDto } from './dto/set-access.dto';
import type { Enrolment } from './interfaces/enrolment.interface';
import type { OwnAccount } from './interfaces/own-account.interface';
import type { SessionResponse } from './interfaces/session-response.interface';
import { LinkRateLimitGuard } from './link-rate-limit.guard';
import { toSessionResponse } from './session-response';

/** An operator's own access: by the link emailed to them, or from inside the console. */
@Controller('operator/v1')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Post('access/enrolment')
  @HttpCode(200)
  @UseGuards(LinkRateLimitGuard)
  enrolment(@Body() body: EnrolmentDto): Promise<Enrolment> {
    return this.access.enrolment(new Capability(body.link));
  }

  @Post('access')
  @HttpCode(200)
  @UseGuards(LinkRateLimitGuard)
  async set(@Body() body: SetAccessDto): Promise<SessionResponse> {
    return toSessionResponse(await this.access.set({ link: new Capability(body.link), password: new Secret(body.password), code: body.code }));
  }

  /** Always 202 with no body, sent BEFORE any work is done, as a gym's recovery is. */
  @Post('recovery')
  recover(@Req() req: Request, @Res() res: Response, @Body() body: RecoverDto): void {
    let sent!: () => void;
    const responded = new Promise<void>((resolve) => (sent = resolve));
    this.access.recover({ email: new EmailAddress(body.email), origin: req.ip ?? 'unknown' }, responded);
    res.once('finish', sent);
    res.once('close', sent);
    res.status(202).end();
  }

  @Post('recovery/redeem')
  @HttpCode(204)
  @UseGuards(LinkRateLimitGuard)
  redeem(@Body() body: RecoverPasswordDto): Promise<void> {
    return this.access.redeem({ link: new Capability(body.link), password: new Secret(body.password) });
  }

  @Get('me')
  @UseGuards(OperatorSessionGuard)
  me(@CurrentOperator() operator: OperatorClaims): Promise<OwnAccount> {
    return this.access.me(operator);
  }

  @Post('me/password')
  @HttpCode(204)
  @UseGuards(OperatorSessionGuard)
  changePassword(@CurrentOperator() operator: OperatorClaims, @Body() body: ChangePasswordDto): Promise<void> {
    return this.access.changePassword(operator, { current: new Secret(body.currentPassword), next: new Secret(body.newPassword) });
  }
}
