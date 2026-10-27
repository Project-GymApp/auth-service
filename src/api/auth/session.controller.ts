import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { SignIn } from '../../domain/sign-in';
import { Sessions, type TokenPair } from '../../domain/sessions';
import { EmailAddress, RefreshToken, Secret } from '../../sensitive';
import { parseBody } from '../validation';

/**
 * C11: sign-in, renewal, sign-out (001 tokens.md, as amended by research
 * R-006, R-007, R-014). No session required - these precede one (FR-089).
 * Every value is wrapped in its redacting type the moment it is parsed.
 */
const signInBody = z
  .object({
    tenantSlug: z.string().min(1).max(100),
    email: z.string().min(1).max(320),
    password: z.string().min(1).max(4096),
  })
  .strict();

const tokenBody = z.object({ refreshToken: z.string().min(1).max(200) }).strict();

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
    private readonly signIn: SignIn,
    private readonly sessions: Sessions,
  ) {}

  @Post('sign-in')
  @HttpCode(200)
  async create(@Body() raw: unknown): Promise<TokenResponse> {
    const b = parseBody(signInBody, raw);
    return respond(
      await this.signIn.signIn({
        tenantSlug: b.tenantSlug,
        email: new EmailAddress(b.email),
        password: new Secret(b.password),
      }),
    );
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() raw: unknown): Promise<TokenResponse> {
    const b = parseBody(tokenBody, raw);
    return respond(await this.sessions.renew(new RefreshToken(b.refreshToken)));
  }

  @Post('revoke')
  @HttpCode(204)
  async revoke(@Body() raw: unknown): Promise<void> {
    const b = parseBody(tokenBody, raw);
    await this.sessions.signOut(new RefreshToken(b.refreshToken));
  }
}
