import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { Redemption } from '../../domain/redemption';
import { Capability, EmailAddress, Secret } from '../../sensitive';
import { parseBody } from '../validation';

/**
 * Setting a secret through an activation or recovery capability. No session:
 * the capability is the authority, and the short code in the link names the
 * gym (research R-003). Bounds on the secret are configuration (FR-020).
 *
 * Every value is wrapped in its redacting type the moment it is parsed.
 */
const body = z
  .object({
    tenantSlug: z.string().min(1).max(100),
    capability: z.string().min(1).max(200),
    email: z.string().min(1).max(320),
    // Upper bound here only caps the request; the policy bound is checked in the domain.
    secret: z.string().max(4096),
  })
  .strict();

@Controller('api/v1/auth')
export class SecretController {
  constructor(private readonly redemption: Redemption) {}

  @Post('secret')
  @HttpCode(204)
  async redeem(@Body() raw: unknown): Promise<void> {
    const b = parseBody(body, raw);
    await this.redemption.redeem({
      tenantSlug: b.tenantSlug,
      capability: new Capability(b.capability),
      email: new EmailAddress(b.email),
      secret: new Secret(b.secret),
    });
  }
}
