import type { EnteredSession } from './interfaces/entered-session.interface';
import type { SessionResponse } from './interfaces/session-response.interface';

/** The one place a session token is revealed: into the response that hands it to its holder. */
export function toSessionResponse({ sessionToken, ...session }: EnteredSession): SessionResponse {
  return { sessionToken: sessionToken.reveal(), ...session };
}
