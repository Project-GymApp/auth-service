import type { TokenPair } from './interfaces/token-pair.interface';
import type { TokenResponse } from './interfaces/token-response.interface';

/** The one place a refresh token is revealed: into the response that hands it to its holder. */
export function toTokenResponse(pair: TokenPair): TokenResponse {
  return { accessToken: pair.accessToken, refreshToken: pair.refreshToken.reveal(), expiresIn: pair.expiresIn };
}
