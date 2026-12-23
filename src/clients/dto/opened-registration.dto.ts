import { IsString, IsUUID, ValidateIf } from 'class-validator';

export class OpenedRegistrationDto {
  @ValidateIf((o: OpenedRegistrationDto) => o.userId !== null) @IsUUID('loose') userId!: string | null;
  @IsString() firstName!: string;
  @IsString() lastName!: string;
  @IsString() email!: string;
}
