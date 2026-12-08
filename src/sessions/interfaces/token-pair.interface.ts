import type { RefreshToken } from '../../common/sensitive';

export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: RefreshToken;
  readonly expiresIn: number;
}
