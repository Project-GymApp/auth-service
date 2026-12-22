export type ClientEmail =
  | { found: true; userId: string; email: string | null; displayName: string; status: string }
  | { found: false };
