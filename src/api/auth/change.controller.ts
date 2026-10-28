import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequiresSession } from '../../security/permission.guard';
import type { AuthenticatedRequest } from '../../security/session.guard';
import { Change } from '../../domain/change';
import { EmailAddress, Secret } from '../../sensitive';
import { parseBody } from '../validation';

/**
 * POST /api/v1/auth/secret/change - the session's own subject only (FR-018,
 * FR-019). Answers a fresh pair: the caller stays signed in, every other
 * session of theirs stops renewing (research R-015).
 */
const body = z
  .object({
    currentSecret: z.string().min(1).max(4096),
    // The policy bound is checked in the domain; this only caps the request.
    newSecret: z.string().max(4096),
    email: z.string().min(1).max(320),
  })
  .strict();

@Controller('api/v1/auth/secret')
export class ChangeController {
  constructor(private readonly changes: Change) {}

  @Post('change')
  @HttpCode(200)
  @RequiresSession()
  async change(@Req() req: AuthenticatedRequest, @Body() raw: unknown): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const b = parseBody(body, raw);
    const pair = await this.changes.change(req.auth, {
      currentSecret: new Secret(b.currentSecret),
      newSecret: new Secret(b.newSecret),
      email: new EmailAddress(b.email),
    });
    return { accessToken: pair.accessToken, refreshToken: pair.refreshToken.reveal(), expiresIn: pair.expiresIn };
  }
}
