import { IsInt, IsNotEmpty, IsString, IsUUID } from 'class-validator';

/**
 * A client session's claims (013): `client` in place of `staff`, and no
 * `perms`. A token carrying `staff` or `perms` as well is refused by the verifier.
 */
export class ClientSessionClaimsDto {
  @IsUUID('loose') sub!: string;
  @IsUUID('loose') tenant!: string;
  @IsUUID('loose') client!: string;
  @IsInt() iat!: number;
  @IsInt() exp!: number;
  @IsString() @IsNotEmpty() jti!: string;
}
