import { IsString, IsUUID, Length } from 'class-validator';
import { Trim } from '../../common/validation';

export class ProvisionOwnerDto {
  @IsUUID('loose') staffId!: string;
  @IsString() @Length(1, 320) email!: string;
  @Trim() @IsString() @Length(1, 200) displayName!: string;
}
