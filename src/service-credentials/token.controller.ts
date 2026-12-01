import { Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { TokenService } from './token.service';

/**
 * POST /internal/v1/oauth/token (001 C21). No session: the client assertion
 * is the authority. Answers RFC 6749's shape itself - including its errors -
 * so the problem-details filter never rewrites them, and is never cached.
 */
@Controller('internal/v1/oauth')
export class TokenController {
  constructor(private readonly tokens: TokenService) {}

  @Post('token')
  async token(@Body() form: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const { status, body } = await this.tokens.issue(form ?? {});
    res.status(status).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(body);
  }
}
