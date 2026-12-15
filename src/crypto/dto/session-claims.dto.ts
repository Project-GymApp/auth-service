import { IsArray, IsInt, IsNotEmpty, IsString, IsUUID } from 'class-validator';

/**
 * An access token's claims, exactly as the platform fixes them. `iss` is not here: the
 * verifier already pins it.
 */
export class SessionClaimsDto {
  @IsUUID('loose') sub!: string;
  @IsUUID('loose') tenant!: string;
  @IsUUID('loose') staff!: string;
  @IsArray() @IsString({ each: true }) perms!: string[];
  @IsInt() iat!: number;
  @IsInt() exp!: number;
  @IsString() @IsNotEmpty() jti!: string;
}

