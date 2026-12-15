/** C35 (013): a client's login address, name and status, as People gives them to Auth alone. */
export type ClientEmail =
  | { found: true; userId: string; email: string | null; displayName: string; status: string }
  | { found: false };
