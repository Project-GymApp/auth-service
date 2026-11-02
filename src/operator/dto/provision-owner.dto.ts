import { IsString, Length, Matches } from 'class-validator';
import { Trim, UUID } from '../../common/validation';

export class ProvisionOwnerDto {
  @IsString() @Matches(UUID) staffId!: string;
  @IsString() @Length(1, 320) email!: string;
  @Trim() @IsString() @Length(1, 200) displayName!: string;
}
