import { Module } from '@nestjs/common';
import { EmailChangeController } from './email-change.controller';
import { EmailChangeService } from './email-change.service';

/** A client's own account (013 US7). */
@Module({
  controllers: [EmailChangeController],
  providers: [EmailChangeService],
})
export class MeModule {}
