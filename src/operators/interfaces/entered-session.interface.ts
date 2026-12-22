import type { SessionToken } from '../../common/sensitive/session-token';
import type { RenewedSession } from './renewed-session.interface';

export interface EnteredSession extends RenewedSession {
  readonly sessionToken: SessionToken;
}
