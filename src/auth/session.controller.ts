import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { EmailAddress, RefreshToken, Secret } from '../common/sensitive';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { SignInDto } from './dto/sign-in.dto';
import { SessionsService, type TokenPair } from './sessions.service';
import { SignInService } from './sign-in.service';

/**
 * C11: sign-in, renewal, sign-out (001 tokens.md, as amended by research
 * R-006, R-007, R-014). No session required - these precede one (FR-089).
 * Every value is wrapped in its redacting type the moment it is validated.
 */
interface TokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** The one place a refresh token is revealed: into the response that hands it to its holder. */
function respond(pair: TokenPair): TokenResponse {
  return { accessToken: pair.accessToken, refreshToken: pair.refreshToken.reveal(), expiresIn: pair.expiresIn };
}

@Controller('api/v1/auth')
export class SessionController {
  constructor(
    private readonly signIn: SignInService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('sign-in')
  @HttpCode(200)
  async create(@Body() body: SignInDto): Promise<TokenResponse> {
    return respond(
      await this.signIn.signIn({
        tenantSlug: body.tenantSlug,
        email: new EmailAddress(body.email),
        password: new Secret(body.password),
      }),
    );
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() body: RefreshTokenDto): Promise<TokenResponse> {
    return respond(await this.sessions.renew(new RefreshToken(body.refreshToken)));
  }

  @Post('revoke')
  @HttpCode(204)
  async revoke(@Body() body: RefreshTokenDto): Promise<void> {
    await this.sessions.signOut(new RefreshToken(body.refreshToken));
  }
}
