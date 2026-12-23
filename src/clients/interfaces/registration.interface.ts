export interface OpenedRegistration {
  readonly userId: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export interface ConfirmedRegistration {
  readonly userId: string;
  readonly clientId: string;
  readonly email: string;
  readonly planId: string | null;
  readonly branchId: string | null;
}
