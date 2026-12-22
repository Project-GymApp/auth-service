import { Controller, Get, Header } from '@nestjs/common';
import type { JWK } from 'jose';
import { SigningKeys } from '../crypto/signing-keys.service';

@Controller('internal/v1/.well-known')
export class JwksController {
  private document?: Promise<{ keys: JWK[] }>;

  constructor(private readonly keys: SigningKeys) {}

  @Get('jwks.json')
  @Header('Cache-Control', 'max-age=300')
  jwks(): Promise<{ keys: JWK[] }> {
    this.document ??= this.keys.jwks();
    return this.document;
  }
}
