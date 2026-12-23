import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Capability } from '../common/sensitive/capability';
import { Secret } from '../common/sensitive/secret';
import { ConfirmRegistrationDto } from './dto/confirm-registration.dto';
import { RegistrationStateDto } from './dto/registration-state.dto';
import type { RegistrationConfirmed, RegistrationState } from './interfaces/registration.interface';
import { RegistrationService } from './registration.service';

@Controller('api/v1/auth/registration')
export class RegistrationController {
  constructor(private readonly registration: RegistrationService) {}

  @Post('state')
  @HttpCode(200)
  state(@Body() body: RegistrationStateDto): Promise<RegistrationState> {
    return this.registration.state(body.tenantSlug, new Capability(body.capability));
  }

  @Post()
  @HttpCode(200)
  confirm(@Body() body: ConfirmRegistrationDto): Promise<RegistrationConfirmed> {
    return this.registration.confirm(body.tenantSlug, new Capability(body.capability), new Secret(body.secret ?? ''));
  }
}
