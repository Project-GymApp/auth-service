import { Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { TokenService } from './token.service';

@Controller('internal/v1/oauth')
export class TokenController {
  constructor(private readonly tokens: TokenService) {}

  @Post('token')
  async token(@Body() form: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const { status, body } = await this.tokens.issue(form ?? {});
    res.status(status).set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(body);
  }
}
