export type NextStep = 'CHOOSE_PASSWORD' | 'CONFIRM' | 'ENTER';

export interface RegistrationState {
  readonly next: NextStep;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
}

export interface RegistrationConfirmed {
  readonly email: string;
  readonly planId?: string;
  readonly branchId?: string;
}
