import { IsIn, IsString, IsUUID, ValidateIf } from 'class-validator';

export class ClientEmailDto {
  @IsUUID('loose') clientId!: string;
  @IsUUID('loose') userId!: string;
  @ValidateIf((o: ClientEmailDto) => o.email !== null) @IsString() email!: string | null;
  @IsString() displayName!: string;
  @IsIn(['ACTIVE', 'INACTIVE']) status!: string;
}
