/** Who an operator's access token speaks for, and in which session. */
export interface OperatorClaims {
  readonly operatorId: string;
  readonly sessionId: string;
}
