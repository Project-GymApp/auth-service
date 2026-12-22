import { IsInt, IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class ClientSessionClaimsDto {
  @IsUUID('loose') sub!: string;
  @IsUUID('loose') tenant!: string;
  @IsUUID('loose') client!: string;
  @IsInt() iat!: number;
  @IsInt() exp!: number;
  @IsString() @IsNotEmpty() jti!: string;
}
