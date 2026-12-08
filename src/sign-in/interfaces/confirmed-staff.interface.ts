declare const confirmed: unique symbol;

/** A staff member People has just confirmed active in this tenant; only CredentialsService.confirmStaff() makes one. */
export interface ConfirmedStaff {
  readonly tenantId: string;
  readonly staffId: string;
  readonly userId: string;
  readonly [confirmed]: true;
}
