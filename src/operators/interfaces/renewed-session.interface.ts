export interface RenewedSession {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly operator: { readonly id: string; readonly name: string; readonly email: string };
  readonly endsAt: Date;
}
