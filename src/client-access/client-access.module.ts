import { Module } from '@nestjs/common';
import { ClientAccessController } from './client-access.controller';
import { ClientAccessService } from './client-access.service';

/** Staff giving a client access to the portal (013 US1). */
@Module({
  controllers: [ClientAccessController],
  providers: [ClientAccessService],
})
export class ClientAccessModule {}
