import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { EmailAddress } from '../common/sensitive/email-address';
import { Secret } from '../common/sensitive/secret';
import type { TokenResponse } from '../sessions/interfaces/token-response.interface';
import { toTokenResponse } from '../sessions/token-response';
import { SignInDto } from './dto/sign-in.dto';
import { SignInService } from './sign-in.service';

/**
 * Sign-in. No session
 * required - it precedes one. Every value is wrapped in its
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
        profile: body.profile,
      }),
    );
  }
}
