import { type CanActivate, type ExecutionContext, Injectable, UseGuards, applyDecorators } from '@nestjs/common';
import { SessionTokens } from '../../crypto/session-token.service';
import { ClientSessionGuard } from './client-session.guard';
import { SessionGuard } from './session.guard';

@Injectable()
export class EitherSessionGuard implements CanActivate {
  private readonly staff: SessionGuard;
  private readonly client: ClientSessionGuard;

  constructor(tokens: SessionTokens) {
    this.staff = new SessionGuard(tokens);
    this.client = new ClientSessionGuard(tokens);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      return await this.staff.canActivate(context);
    } catch {
      return this.client.canActivate(context);
    }
  }
}

export function RequiresEitherSession(): MethodDecorator & ClassDecorator {
  return applyDecorators(UseGuards(EitherSessionGuard));
}
