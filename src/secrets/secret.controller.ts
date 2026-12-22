import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import { Secret } from '../common/sensitive/secret';
import { RedeemSecretDto } from './dto/redeem-secret.dto';
import { RedemptionService } from './redemption.service';

@Controller('api/v1/auth')
export class SecretController {
  constructor(private readonly redemption: RedemptionService) {}

  @Post('secret')
  @HttpCode(204)
  async redeem(@Body() body: RedeemSecretDto): Promise<void> {
    await this.redemption.redeem({
      tenantSlug: body.tenantSlug,
      capability: new Capability(body.capability),
      email: new EmailAddress(body.email),
      secret: new Secret(body.secret),
    });
  }
}
