import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { EmailAddress } from '../common/sensitive/email-address';
import { RecoveryRequestDto } from './dto/recovery-request.dto';
import { RecoveryService } from './recovery.service';

@Controller('api/v1/auth')
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}

  @Post('recovery')
  request(@Req() req: Request, @Res() res: Response, @Body() body: RecoveryRequestDto): void {
    let sent!: () => void;
    const responded = new Promise<void>((resolve) => (sent = resolve));
    void this.recovery.run({ tenantSlug: body.tenantSlug, email: new EmailAddress(body.email), origin: req.ip ?? 'unknown' }, responded);
    res.once('finish', sent);
    res.once('close', sent);
    res.status(202).end();
  }
}
