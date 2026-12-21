import type { SessionToken } from '../../common/sensitive/session-token';
import type { RenewedSession } from './renewed-session.interface';

/** What entering gives: the session's own token, once, and a first access token. */
export interface EnteredSession extends RenewedSession {
  readonly sessionToken: SessionToken;
}
