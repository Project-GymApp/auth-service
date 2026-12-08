import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { EmailAddress } from '../common/sensitive';
import { RecoveryRequestDto } from './dto/recovery-request.dto';
import { RecoveryService } from './recovery.service';

/**
 * POST /api/v1/auth/recovery - always 202 with no body, sent BEFORE any work
 * is done (research R-008). The work starts once the response has finished,
 * and nothing it does can change what the caller saw (FR-014, SC-008).
 */
@Controller('api/v1/auth')
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}

  @Post('recovery')
  request(@Req() req: Request, @Res() res: Response, @Body() body: RecoveryRequestDto): void {
    // Registered now, inside the request's correlation context; held until the
    // response has finished.
    let sent!: () => void;
    const responded = new Promise<void>((resolve) => (sent = resolve));
    void this.recovery.run({ tenantSlug: body.tenantSlug, email: new EmailAddress(body.email), origin: req.ip ?? 'unknown' }, responded);
    res.once('finish', sent);
    res.once('close', sent);
    res.status(202).end();
  }
}
