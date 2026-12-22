declare const confirmed: unique symbol;

export interface ConfirmedStaff {
  readonly tenantId: string;
  readonly staffId: string;
  readonly userId: string;
  readonly [confirmed]: true;
}
