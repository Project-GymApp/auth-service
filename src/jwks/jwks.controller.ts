import { Controller, Get, Header } from '@nestjs/common';
import type { JWK } from 'jose';
import { SigningKeys } from '../crypto/signing-keys.service';

/**
 * C13 - verification material (FR-031, FR-065, research R-005).
 *
 * The public half of EVERY key present, signer or not, so a key added for
 * rotation is published before it signs and an old one stays published until
 * its tokens have expired. No session: these are public keys, and every
 * service verifies locally from them without ever calling this one (FR-223).
 * Keys change only on restart, so the document is built once.
 */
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
