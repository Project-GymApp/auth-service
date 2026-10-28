import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Recovery } from '../../domain/recovery';
import { EmailAddress } from '../../sensitive';
import { parseBody } from '../validation';

/**
 * POST /api/v1/auth/recovery - always 202 with no body, sent BEFORE any work
 * is done (research R-008). The work starts once the response has finished,
 * and nothing it does can change what the caller saw (FR-014, SC-008).
 */
const body = z
  .object({
    tenantSlug: z.string().min(1).max(100),
    email: z.string().min(1).max(320),
  })
  .strict();

@Controller('api/v1/auth')
export class RecoveryController {
  constructor(private readonly recovery: Recovery) {}

  @Post('recovery')
  request(@Req() req: Request, @Res() res: Response, @Body() raw: unknown): void {
    const b = parseBody(body, raw);
    // Registered now, inside the request's correlation context; held until the
    // response has finished.
    let sent!: () => void;
    const responded = new Promise<void>((resolve) => (sent = resolve));
    void this.recovery.run({ tenantSlug: b.tenantSlug, email: new EmailAddress(b.email), origin: req.ip ?? 'unknown' }, responded);
    res.once('finish', sent);
    res.once('close', sent);
    res.status(202).end();
  }
}
