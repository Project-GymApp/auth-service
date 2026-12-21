import type { RenewedSession } from './renewed-session.interface';

export interface SessionResponse extends RenewedSession {
  readonly sessionToken: string;
}
