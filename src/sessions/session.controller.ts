import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { RefreshToken } from '../common/sensitive';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import type { TokenResponse } from './interfaces/token-response.interface';
import { SessionsService } from './sessions.service';
import { toTokenResponse } from './token-response';

/**
 * C11 renewal and sign-out (001 tokens.md, as amended by research R-007,
 * R-014). No session required - the refresh token is the authority (FR-089).
 * Every value is wrapped in its redacting type the moment it is validated.
 */
@Controller('api/v1/auth')
export class SessionController {
  constructor(private readonly sessions: SessionsService) {}

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() body: RefreshTokenDto): Promise<TokenResponse> {
    return toTokenResponse(await this.sessions.renew(new RefreshToken(body.refreshToken)));
  }

  @Post('revoke')
  @HttpCode(204)
  async revoke(@Body() body: RefreshTokenDto): Promise<void> {
    await this.sessions.signOut(new RefreshToken(body.refreshToken));
  }
}
