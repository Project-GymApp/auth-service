export interface OwnAccount {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly session: { readonly startedAt: Date; readonly endsAt: Date };
}
