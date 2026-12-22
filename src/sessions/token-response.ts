import type { TokenPair } from './interfaces/token-pair.interface';
import type { TokenResponse } from './interfaces/token-response.interface';

export function toTokenResponse(pair: TokenPair): TokenResponse {
  return { accessToken: pair.accessToken, refreshToken: pair.refreshToken.reveal(), expiresIn: pair.expiresIn };
}
