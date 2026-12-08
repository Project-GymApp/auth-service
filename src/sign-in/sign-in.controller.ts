import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { EmailAddress, Secret } from '../common/sensitive';
import type { TokenResponse } from '../sessions/interfaces/token-response.interface';
import { toTokenResponse } from '../sessions/token-response';
import { SignInDto } from './dto/sign-in.dto';
import { SignInService } from './sign-in.service';

/**
 * C11 sign-in (001 tokens.md, as amended by research R-006). No session
 * required - it precedes one (FR-089). Every value is wrapped in its
 * redacting type the moment it is validated.
 */
@Controller('api/v1/auth')
export class SignInController {
  constructor(private readonly signIn: SignInService) {}

  @Post('sign-in')
  @HttpCode(200)
  async create(@Body() body: SignInDto): Promise<TokenResponse> {
    return toTokenResponse(
      await this.signIn.signIn({
        tenantSlug: body.tenantSlug,
        email: new EmailAddress(body.email),
        password: new Secret(body.password),
      }),
    );
  }
}
