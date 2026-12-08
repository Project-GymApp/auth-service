export interface Grant {
  readonly client: string;
  readonly audience: string;
  readonly scopes: readonly string[];
}
