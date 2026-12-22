import type { EnteredSession } from './interfaces/entered-session.interface';
import type { SessionResponse } from './interfaces/session-response.interface';

export function toSessionResponse({ sessionToken, ...session }: EnteredSession): SessionResponse {
  return { sessionToken: sessionToken.reveal(), ...session };
}
