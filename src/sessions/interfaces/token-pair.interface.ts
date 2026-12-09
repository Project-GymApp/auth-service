import type { RefreshToken } from '../../common/sensitive/refresh-token';

export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: RefreshToken;
  readonly expiresIn: number;
}
